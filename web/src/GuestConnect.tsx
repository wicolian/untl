import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import "./guest-connect.css";

type SourceId = "csv" | "json" | "sheets" | "postgres" | "mysql" | "hubspot";

type Connection = {
  id: string;
  source: SourceId;
  label: string;
  rows: number;
  updated: number;
};

type State = {
  enabled: boolean;
  table?: string;
  sources: SourceId[];
  connections: Connection[];
};

const SOURCES: Record<
  SourceId,
  { name: string; hint: string; action: string }
> = {
  csv: {
    name: "CSV file",
    hint: "First row names the columns. Up to 1 MB and 2,000 rows.",
    action: "Upload CSV",
  },
  json: {
    name: "JSON link",
    hint: "Use a public HTTPS link to an array of records. Up to 1 MB and 2,000 rows.",
    action: "Connect JSON",
  },
  sheets: {
    name: "Google Sheet",
    hint: "Share the sheet with anyone who has the link, then paste its address.",
    action: "Connect sheet",
  },
  postgres: {
    name: "Postgres",
    hint: "Read-only connection string. Public database addresses only.",
    action: "Connect database",
  },
  mysql: {
    name: "MySQL",
    hint: "Read-only connection string. Public database addresses only.",
    action: "Connect database",
  },
  hubspot: {
    name: "HubSpot",
    hint: "Private app token with read access to CRM objects.",
    action: "Connect HubSpot",
  },
};

function rowsText(n: number) {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "row" : "rows"}`;
}

function when(at: number) {
  try {
    return new Date(at).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export default function GuestConnect() {
  const [state, setState] = useState<State | null>(null);
  const [source, setSource] = useState<SourceId>("csv");
  const [csv, setCsv] = useState("");
  const [csvName, setCsvName] = useState("");
  const [sheetUrl, setSheetUrl] = useState("");
  const [jsonUrl, setJsonUrl] = useState("");
  const [dbUrl, setDbUrl] = useState("");
  const [dbTable, setDbTable] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    try {
      const next = await api<State>("/api/site/connect");
      setState(next);
      if (next.enabled && next.sources.length > 0) {
        setSource((current) =>
          next.sources.includes(current) ? current : next.sources[0],
        );
      }
    } catch {
      setState(null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!state || !state.enabled || state.sources.length === 0) return null;

  const connections = state.connections || [];
  const meta = SOURCES[source];

  const ready =
    source === "csv"
      ? csv.trim().length > 0
      : source === "json"
        ? jsonUrl.trim().length > 0
      : source === "sheets"
        ? sheetUrl.trim().length > 0
        : source === "postgres" || source === "mysql"
          ? dbUrl.trim().length > 0
          : token.trim().length > 0;

  function upsert(connection: Connection) {
    setState((current) => {
      if (!current) return current;
      const rest = current.connections.filter(
        (c) => c.id !== connection.id && c.source !== connection.source,
      );
      return { ...current, connections: [...rest, connection] };
    });
  }

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !ready) return;
    setBusy("connect");
    setError("");
    setNotice("");
    const body: Record<string, string> = { source };
    if (source === "csv") {
      body.csv = csv;
      if (csvName.trim()) body.name = csvName.trim();
    } else if (source === "json") {
      body.url = jsonUrl.trim();
    } else if (source === "sheets") {
      body.url = sheetUrl.trim();
    } else if (source === "postgres" || source === "mysql") {
      body.url = dbUrl.trim();
      if (dbTable.trim()) body.table = dbTable.trim();
    } else {
      body.token = token.trim();
    }
    try {
      const reply = await api<{ connection: Connection }>("/api/site/connect", body);
      upsert(reply.connection);
      setNotice(
        `Connected ${rowsText(reply.connection.rows)} from ${reply.connection.label}.`,
      );
      if (source === "csv") {
        setCsv("");
        setCsvName("");
      } else if (source === "json") {
        setJsonUrl("");
      } else if (source === "sheets") {
        setSheetUrl("");
      } else if (source === "postgres" || source === "mysql") {
        setDbUrl("");
        setDbTable("");
      } else {
        setToken("");
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function refresh(connection: Connection) {
    if (busy) return;
    setBusy(connection.id);
    setError("");
    setNotice("");
    try {
      const reply = await api<{ connection: Connection }>(
        `/api/site/connect/${connection.id}/refresh`,
        {},
      );
      upsert(reply.connection);
      setNotice(
        `Refreshed ${rowsText(reply.connection.rows)} from ${reply.connection.label}.`,
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function disconnect(connection: Connection) {
    if (busy) return;
    setBusy(connection.id);
    setError("");
    setNotice("");
    try {
      await api(`/api/site/connect/${connection.id}/disconnect`, {});
      setState((current) =>
        current
          ? {
              ...current,
              connections: current.connections.filter(
                (c) => c.id !== connection.id,
              ),
            }
          : current,
      );
      setNotice(`Disconnected ${connection.label}. Its rows were removed.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="gc" aria-labelledby="gc-title">
      <div className="gc-head">
        <div>
          <h2 id="gc-title">Connect your data</h2>
          <p className="gc-sub">
            Use this app on your own numbers. Only you and the app owner see
            what you connect.
          </p>
        </div>
        {state.table && <span className="gc-target">Fills {state.table}</span>}
      </div>

      {connections.length > 0 ? (
        <ul className="gc-list" aria-label="Connected sources">
          {connections.map((connection) => (
            <li key={connection.id} className="gc-item">
              <div className="gc-item-main">
                <span className="gc-item-label">{connection.label}</span>
                <span className="gc-item-meta">
                  {rowsText(connection.rows)}
                  {connection.updated ? `, updated ${when(connection.updated)}` : ""}
                </span>
              </div>
              <div className="gc-item-actions">
                {connection.source !== "csv" && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => void refresh(connection)}
                  >
                    {busy === connection.id ? "Refreshing…" : "Refresh"}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => void disconnect(connection)}
                >
                  Disconnect
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="gc-empty">
          Nothing connected yet. Choose a source below to bring in your rows.
        </p>
      )}

      {notice && (
        <div className="gc-notice" role="status">
          <span>{notice}</span>
          <button
            type="button"
            className="gc-link"
            onClick={() => window.location.reload()}
          >
            Reload app
          </button>
        </div>
      )}
      {error && (
        <p className="gc-error" role="alert">
          {error}
        </p>
      )}

      <div className="gc-sources" role="group" aria-label="Source">
        {state.sources.map((id) => (
          <button
            key={id}
            type="button"
            className="gc-chip"
            aria-pressed={source === id}
            disabled={busy !== null}
            onClick={() => {
              setSource(id);
              setError("");
            }}
          >
            {SOURCES[id].name}
          </button>
        ))}
      </div>

      <form className="gc-form" onSubmit={(e) => void connect(e)}>
        {source === "csv" && (
          <>
            <div className="gc-field">
              <Label htmlFor="gc-csv-file">CSV file</Label>
              <input
                id="gc-csv-file"
                className="gc-file"
                type="file"
                accept=".csv,.tsv,.txt,text/csv,text/plain"
                disabled={busy !== null}
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  if (file.size > 1_000_000) {
                    setError("Keep the CSV under 1 MB.");
                    return;
                  }
                  setCsvName(file.name);
                  setCsv(await file.text());
                  setError("");
                }}
              />
            </div>
            <div className="gc-field">
              <Label htmlFor="gc-csv-text">Or paste CSV rows</Label>
              <textarea
                id="gc-csv-text"
                className="gc-textarea"
                rows={3}
                spellCheck={false}
                placeholder={"name,domain\nAcme,acme.com"}
                value={csv}
                disabled={busy !== null}
                onChange={(e) => {
                  setCsv(e.target.value);
                  if (!e.target.value) setCsvName("");
                }}
              />
            </div>
          </>
        )}
        {source === "json" && (
          <div className="gc-field">
            <Label htmlFor="gc-json">JSON address</Label>
            <Input
              id="gc-json"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://example.org/accounts.json"
              value={jsonUrl}
              disabled={busy !== null}
              onChange={(e) => setJsonUrl(e.target.value)}
            />
          </div>
        )}
        {source === "sheets" && (
          <div className="gc-field">
            <Label htmlFor="gc-sheet">Sheet link</Label>
            <Input
              id="gc-sheet"
              type="url"
              inputMode="url"
              spellCheck={false}
              placeholder="https://docs.google.com/spreadsheets/d/..."
              value={sheetUrl}
              disabled={busy !== null}
              onChange={(e) => setSheetUrl(e.target.value)}
            />
          </div>
        )}
        {(source === "postgres" || source === "mysql") && (
          <>
            <div className="gc-field">
              <Label htmlFor="gc-db">Connection string</Label>
              <Input
                id="gc-db"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  source === "postgres"
                    ? "postgres://user:password@host:5432/database"
                    : "mysql://user:password@host:3306/database"
                }
                value={dbUrl}
                disabled={busy !== null}
                onChange={(e) => setDbUrl(e.target.value)}
              />
            </div>
            <div className="gc-field">
              <Label htmlFor="gc-db-table">Table (optional)</Label>
              <Input
                id="gc-db-table"
                spellCheck={false}
                placeholder="public.accounts"
                value={dbTable}
                disabled={busy !== null}
                onChange={(e) => setDbTable(e.target.value)}
              />
            </div>
          </>
        )}
        {source === "hubspot" && (
          <div className="gc-field">
            <Label htmlFor="gc-hubspot">Private app token</Label>
            <Input
              id="gc-hubspot"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="pat-na1-..."
              value={token}
              disabled={busy !== null}
              onChange={(e) => setToken(e.target.value)}
            />
          </div>
        )}

        <p className="gc-hint">{meta.hint}</p>
        <div className="gc-submit">
          <Button type="submit" disabled={busy !== null || !ready}>
            {busy === "connect" ? "Connecting…" : meta.action}
          </Button>
          <p className="gc-privacy">
            Credentials are encrypted and used only when you refresh. They are
            deleted when you disconnect or the app ends.
          </p>
        </div>
      </form>
    </section>
  );
}

// On the plain share link nobody is signed in, so nobody can connect data.
// When the owner allows it, name the app's own address to sign in there.
export function ConnectSignInNote({ at }: { at: string }) {
  let host = "";
  try {
    const url = new URL(at);
    if (url.protocol === "https:") host = url.hostname;
  } catch {
    host = "";
  }
  if (!host) return null;
  return (
    <p className="gc-signin">
      <span>
        Try it on your own data: sign in at <strong>{host}</strong> to connect a
        CSV, Sheet, database or CRM.
      </span>
      <a className="u-link" href={"https://" + host + "/"}>
        Sign in
      </a>
    </p>
  );
}
