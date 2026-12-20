import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ExternalLink,
  GitBranch,
  RefreshCw,
} from "lucide-react";
import { api, ApiError } from "../api";
import { Button } from "@/components/ui/button";
import "./githubSync.css";

type RepoLink = { name: string; url: string; branch: string };
type Status = {
  app: boolean;
  connected: boolean;
  login: string | null;
  account: string | null;
  repo: RepoLink | null;
  lastSync: number | null;
  lastSha: string | null;
  lastVersion: number | null;
  lastError: string;
  defaultName: string;
  canEdit: boolean;
};
type RepoOption = { name: string; private: boolean; empty: boolean };

function when(at: number) {
  return new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function GitHubSync({
  projectId,
  refresh,
  onPulled,
}: {
  projectId: string | null;
  refresh?: unknown;
  onPulled?: (file?: string, version?: number) => void;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [name, setName] = useState("");
  const nameTouched = useRef(false);
  const [isPrivate, setIsPrivate] = useState(true);
  const [picker, setPicker] = useState(false);
  const [repos, setRepos] = useState<RepoOption[] | null>(null);
  const [picked, setPicked] = useState("");
  const [reposError, setReposError] = useState("");

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoadError("");
    try {
      const reply = await api<Status>(`/api/projects/${projectId}/github`);
      setStatus(reply);
      setName((current) =>
        nameTouched.current && current ? current : reply.defaultName,
      );
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load, refresh]);

  async function loadRepos() {
    if (!projectId) return;
    setReposError("");
    setRepos(null);
    try {
      const reply = await api<{ repos: RepoOption[] }>(
        `/api/projects/${projectId}/github/repos`,
      );
      setRepos(reply.repos);
      const first = reply.repos.find((r) => r.empty);
      setPicked(first?.name ?? "");
    } catch (e) {
      setReposError((e as Error).message);
    }
  }

  async function connect() {
    setError("");
    setNotice("");
    setBusy("Connecting");
    try {
      const reply = await api<{ url: string }>(
        "/api/connections/github/install",
        {},
      );
      window.location.assign(reply.url);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function create() {
    if (!projectId || busy) return;
    setError("");
    setNotice("");
    setBusy("Creating");
    try {
      await api(`/api/projects/${projectId}/github/repo`, {
        name: name.trim(),
        private: isPrivate,
      });
      setNotice("Repository created and the project was pushed.");
      await load();
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof ApiError && (e.code === "GITHUB_PERMISSION" || e.code === "GITHUB_NAME")) {
        setPicker(true);
        void loadRepos();
      }
    } finally {
      setBusy("");
    }
  }

  async function pushToExisting() {
    if (!projectId || busy || !picked) return;
    setError("");
    setNotice("");
    setBusy("Pushing");
    try {
      await api(`/api/projects/${projectId}/github/repo`, { repo: picked });
      setNotice("Project pushed to " + picked + ".");
      setPicker(false);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function syncNow() {
    if (!projectId || busy) return;
    setError("");
    setNotice("");
    setBusy("Syncing");
    try {
      const reply = await api<{ changed: boolean; version: number }>(
        `/api/projects/${projectId}/github/sync`,
        {},
      );
      setNotice(
        reply.changed
          ? `Pushed version ${reply.version} to GitHub.`
          : "GitHub already has the latest version.",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
      await load();
    } finally {
      setBusy("");
    }
  }

  async function pullNow() {
    if (!projectId || busy) return;
    setError("");
    setNotice("");
    setBusy("Pulling");
    try {
      const reply = await api<{
        ok: boolean;
        upToDate?: boolean;
        version?: { n: number };
        file?: string;
        error?: string;
      }>(`/api/projects/${projectId}/github/pull`, {});
      if (!reply.ok) {
        setError(reply.error || "The GitHub files did not build. Nothing was saved.");
      } else if (reply.upToDate) {
        setNotice("GitHub has no new commits.");
      } else {
        setNotice(
          `Imported the GitHub commit as version ${reply.version?.n ?? ""}.`,
        );
        onPulled?.(reply.file, reply.version?.n);
      }
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  if (loadError) {
    return (
      <div className="ghsync is-bad" role="alert">
        <span>GitHub did not load: {loadError}</span>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          Try again
        </Button>
      </div>
    );
  }
  if (!status) return null;
  if (!status.app) {
    return (
      <div className="ghsync">
        <span className="ghsync-note">
          {location.hostname === "demo.untl.fyi"
            ? "GitHub sync is unavailable in this demo. You can still edit and save your app here."
            : "GitHub is not set up on this server."}
        </span>
      </div>
    );
  }

  if (!status.connected) {
    return (
      <div className="ghsync">
        <span className="ghsync-icon" aria-hidden="true">
          <GitBranch size={15} />
        </span>
        <span className="ghsync-note">
          Push this app to a GitHub repository and keep it in sync.
        </span>
        {status.canEdit && (
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void connect()}>
            {busy === "Connecting" ? "Opening GitHub…" : "Connect GitHub"}
          </Button>
        )}
        {error && <span className="ghsync-error" role="alert">{error}</span>}
      </div>
    );
  }

  if (!status.repo || picker) {
    return (
      <div className="ghsync is-form">
        <div className="ghsync-row">
          <span className="ghsync-icon" aria-hidden="true">
            <GitBranch size={15} />
          </span>
          <span className="ghsync-note">
            Connected as <strong>@{status.login}</strong>
            {status.account && status.account !== status.login ? ` (${status.account})` : ""}
          </span>
        </div>
        {status.canEdit ? (
          <>
            <div className="ghsync-row">
              <label className="ghsync-field">
                <span>Repository name</span>
                <input
                  value={name}
                  maxLength={100}
                  placeholder={status.defaultName}
                  aria-label="Repository name"
                  onChange={(e) => {
                    nameTouched.current = true;
                    setName(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void create();
                  }}
                />
              </label>
              <label className="ghsync-check">
                <input
                  type="checkbox"
                  checked={isPrivate}
                  onChange={(e) => setIsPrivate(e.target.checked)}
                />
                <span>Private</span>
              </label>
              <Button size="sm" disabled={!!busy || !name.trim()} onClick={() => void create()}>
                {busy === "Creating" ? "Creating and pushing…" : "Create repository and push"}
              </Button>
              <button
                type="button"
                className="u-link ghsync-link"
                onClick={() => {
                  setPicker(true);
                  void loadRepos();
                }}
              >
                Use an existing empty repository
              </button>
            </div>
            {picker && (
              <div className="ghsync-picker">
                {reposError && (
                  <p className="ghsync-error" role="alert">{reposError}</p>
                )}
                {repos === null && !reposError && (
                  <span className="ghsync-note">Looking for repositories the app can see…</span>
                )}
                {repos !== null && (
                  <>
                    {repos.filter((r) => r.empty).length === 0 ? (
                      <span className="ghsync-note">
                        No empty repositories the app can see. Create one on GitHub, add it to the
                        Untl app, then refresh.
                      </span>
                    ) : (
                      <label className="ghsync-field">
                        <span>Empty repository</span>
                        <select
                          value={picked}
                          aria-label="Existing empty repository"
                          onChange={(e) => setPicked(e.target.value)}
                        >
                          {repos
                            .filter((r) => r.empty)
                            .map((r) => (
                              <option key={r.name} value={r.name}>
                                {r.name} ({r.private ? "private" : "public"})
                              </option>
                            ))}
                        </select>
                      </label>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!!busy}
                      onClick={() => void loadRepos()}
                    >
                      <RefreshCw data-icon="inline-start" /> Refresh list
                    </Button>
                    {repos.some((r) => r.empty) && (
                      <Button size="sm" disabled={!!busy || !picked} onClick={() => void pushToExisting()}>
                        {busy === "Pushing" ? "Pushing…" : "Push to this repository"}
                      </Button>
                    )}
                    <button
                      type="button"
                      className="u-link ghsync-link"
                      onClick={() => setPicker(false)}
                    >
                      Back to new repository
                    </button>
                  </>
                )}
              </div>
            )}
            {error && <span className="ghsync-error" role="alert">{error}</span>}
          </>
        ) : (
          <span className="ghsync-note">
            An owner or builder can connect this app to a repository.
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="ghsync">
      <span className="ghsync-icon" aria-hidden="true">
        <GitBranch size={15} />
      </span>
      <a
        className="ghsync-repo"
        href={status.repo.url}
        target="_blank"
        rel="noopener noreferrer"
      >
        {status.repo.name}
        <ExternalLink size={12} aria-hidden="true" />
      </a>
      <span className="ghsync-note">
        {status.lastSync
          ? `Last sync ${when(status.lastSync)}${status.lastVersion ? ` (version ${status.lastVersion})` : ""}`
          : "Not synced yet"}
      </span>
      {status.canEdit && (
        <>
          <Button
            variant="outline"
            size="sm"
            disabled={!!busy}
            onClick={() => void syncNow()}
          >
            <ArrowUpFromLine data-icon="inline-start" />
            {busy === "Syncing" ? "Syncing…" : "Sync now"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!!busy}
            onClick={() => void pullNow()}
          >
            <ArrowDownToLine data-icon="inline-start" />
            {busy === "Pulling" ? "Pulling…" : "Pull from GitHub"}
          </Button>
        </>
      )}
      {status.lastError && (
        <span className="ghsync-error" role="status">
          Last sync failed: {status.lastError}
        </span>
      )}
      {error && <span className="ghsync-error" role="alert">{error}</span>}
      {notice && <span className="ghsync-notice" role="status">{notice}</span>}
    </div>
  );
}
