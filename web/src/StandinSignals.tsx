import { useCallback, useEffect, useState } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";
import { api } from "./api";
import { copyText } from "./clipboard";

const message = (e: unknown) =>
  e instanceof Error ? e.message : "Couldn’t save. Please try again.";
const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

function CopyLine({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="u-link"
      type="button"
      onClick={async () => {
        try {
          setCopied(await copyText(value));
        } catch {
          setCopied(false);
        }
      }}
    >
      {copied ? <Check size={15} /> : <Copy size={15} />} {label}
    </button>
  );
}

type Hook = {
  enabled: boolean;
  available?: boolean;
  reason?: string;
  endpoint?: string;
  accepted?: string[];
  createdAt?: number;
};

function Webhook({ item }: { item: { id: string } }) {
  const path = "/api/standins/" + encodeURIComponent(item.id) + "/webhook";
  const [hook, setHook] = useState<Hook>();
  const [secret, setSecret] = useState("");
  const [types, setTypes] = useState("check");
  const [busy, work] = useState(false);
  const [error, fail] = useState("");
  const load = useCallback(async () => {
    try {
      setHook(await api<Hook>(path));
      fail("");
    } catch (e) {
      fail(message(e));
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);
  async function install() {
    if (busy) return;
    work(true);
    fail("");
    try {
      const result = await api<Hook & { secret: string }>(path, {
        types: types
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
      });
      setHook({ ...result, enabled: true });
      setSecret(result.secret);
    } catch (e) {
      fail(message(e));
    } finally {
      work(false);
    }
  }
  const endpoint = location.origin + (hook?.endpoint ?? "");
  if (hook && hook.available === false) return null;
  if (!hook && !error) return null;
  return (
    <details className="si-api">
      <summary>Signed webhook</summary>
      <p>
        A scoped receiver for one stand-in. Untl checks an HMAC-SHA256 signature
        over the timestamp and the raw body and refuses timestamps older than
        ten minutes. A redelivered event ID adds no second job.
      </p>
      {error && <p role="alert">{error}</p>}
      {hook?.enabled && (
        <>
          <label>
            Endpoint
            <input readOnly value={endpoint} onFocus={(e) => e.target.select()} />
          </label>
          <CopyLine value={endpoint} label="Copy endpoint" />
          <p>
            Accepted event types: <code>{hook.accepted?.join(", ")}</code>
            {hook.createdAt ? ` · set ${when(hook.createdAt)}` : ""}
          </p>
          <strong>Send a signed event</strong>
          <pre>{`POST ${endpoint}
X-Untl-Signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<rawBody>")>
X-Untl-Timestamp: <unix milliseconds>

{"type":"check","eventId":"pr-42","instruction":"optional","stop":false}`}</pre>
          <p>
            An accepted event queues one inbox item with that event ID. Set{" "}
            <code>stop: true</code> to close the stand-in as a business event,
            for example a quota reset.
          </p>
        </>
      )}
      {secret && (
        <div className="si-secret">
          <strong>Webhook secret</strong>
          <code>{secret}</code>
          <CopyLine value={secret} label="Copy secret" />
          <small>Copy it now. Untl will not show this secret again.</small>
        </div>
      )}
      <div className="si-fields">
        <label>
          {hook?.enabled ? "Replace with new types" : "Accepted event types"}
          <input
            value={types}
            maxLength={200}
            placeholder="check, stop"
            onChange={(e) => setTypes(e.target.value)}
          />
          <small>Comma separated, up to eight.</small>
        </label>
      </div>
      <button
        className={hook?.enabled ? "u-link" : "u-primary"}
        type="button"
        disabled={busy || !types.trim()}
        onClick={() => void install()}
      >
        {busy
          ? "Saving…"
          : hook?.enabled
            ? "Replace secret and types"
            : "Create signed webhook"}
      </button>
    </details>
  );
}

type Reading = {
  createdAt: number;
  healthy: boolean;
  indicator: string;
  description: string;
};

function Recovery({
  item,
  refresh,
}: {
  item: { id: string; status: string };
  refresh: () => void;
}) {
  const path = "/api/standins/" + encodeURIComponent(item.id) + "/recovery";
  const [readings, setReadings] = useState<Reading[]>();
  const [streak, setStreak] = useState(0);
  const [busy, work] = useState(false);
  const [error, fail] = useState("");
  const load = useCallback(async () => {
    try {
      const result = await api<{ readings: Reading[]; streak: number }>(path);
      setReadings(result.readings);
      setStreak(result.streak);
    } catch (e) {
      fail(message(e));
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);
  async function check() {
    if (busy) return;
    work(true);
    fail("");
    try {
      const result = await api<{
        readings: Reading[];
        streak: number;
        closed: boolean;
      }>(path, {});
      setReadings(result.readings);
      setStreak(result.streak);
      if (result.closed) refresh();
    } catch (e) {
      fail(message(e));
    } finally {
      work(false);
    }
  }
  return (
    <details className="si-api">
      <summary>Vendor recovery watch</summary>
      <p>
        Reads the public GitHub status page from Untl’s server. Two healthy
        readings in a row stop this stand-in. You can hand back by hand at any
        time.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="si-actions">
        <button
          className="u-link"
          type="button"
          disabled={busy || item.status !== "active"}
          onClick={() => void check()}
        >
          <RefreshCw size={15} />{" "}
          {busy ? "Reading status page…" : "Check vendor status"}
        </button>
        <span>
          {streak} of 2 healthy readings in a row
        </span>
      </div>
      {!readings && !error && <p>Loading readings…</p>}
      {readings?.length === 0 && <p>No readings yet.</p>}
      {readings?.map((r, i) => (
        <div className="si-entry" key={`${r.createdAt}-${r.indicator}-${i}`}>
          <strong>
            {r.description}{" "}
            <span className={"tag " + (r.healthy ? "live" : "closed")}>
              {r.healthy ? "Healthy" : "Not healthy"}
            </span>
          </strong>
          <span>
            {when(r.createdAt)} · indicator: {r.indicator}
          </span>
        </div>
      ))}
    </details>
  );
}

export default function StandinSignals({
  item,
  refresh,
}: {
  item: { id: string; slot: string; status: string };
  refresh: () => void;
}) {
  const live = item.status === "active";
  const github = item.slot.trim().split(":")[0].toLowerCase() === "github";
  return (
    <>
      {live && <Webhook item={item} />}
      {github && <Recovery item={item} refresh={refresh} />}
    </>
  );
}
