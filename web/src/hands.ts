// Host side of an app's hands: the confirm panel for write actions (outside
// the sandboxed frame), the connect panel, and real feed rows for a draft.
import { api } from "./api";
import type { AppFile } from "./appFile";
import type { FrameHands, RecordDone } from "./liveRecords";
import type { LiveRecord, StepDef } from "./liveTypes";

type Described =
  | { ok: true; label: string; tool: string; where: string; verdict?: string | null; body: string; check?: string }
  | { ok: false; error: string };

const VERDICT: Record<string, string> = {
  APPROVE: "Approve",
  REQUEST_CHANGES: "Request changes",
  COMMENT: "Comment",
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  style: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.setAttribute("style", style);
  if (text !== undefined) node.textContent = text;
  return node;
}

const BUTTON =
  "font:inherit;font-size:14px;padding:8px 14px;border-radius:8px;border:1px solid var(--line,#d4d4d8);background:var(--panel,#fff);color:var(--ink,#18181b);cursor:pointer";
const PRIMARY =
  "font:inherit;font-size:14px;padding:8px 14px;border-radius:8px;border:1px solid var(--accent,#18181b);background:var(--accent,#18181b);color:var(--on,#fff);cursor:pointer";

/** A small modal on the host page. Resolves true on confirm. */
function panel(title: string, build: (body: HTMLElement) => void, confirm: string | null): Promise<boolean> {
  return new Promise((resolve) => {
    const shade = el(
      "div",
      "position:fixed;inset:0;z-index:1000;background:rgb(0 0 0 / .35);display:flex;align-items:center;justify-content:center;padding:16px",
    );
    const box = el(
      "div",
      "width:min(560px,100%);max-height:90dvh;overflow:auto;background:var(--paper,#fff);color:var(--ink,#18181b);border:1px solid var(--line,#d4d4d8);border-radius:12px;padding:20px;display:grid;gap:12px;font:14px/1.5 Geist,system-ui,sans-serif",
    );
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.append(el("h2", "margin:0;font-size:17px;font-weight:600", title));
    const body = el("div", "display:grid;gap:10px");
    build(body);
    box.append(body);
    const row = el("div", "display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap");
    const close = (value: boolean) => {
      shade.remove();
      document.removeEventListener("keydown", onKey);
      resolve(value);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(false);
    };
    const cancel = el("button", BUTTON, confirm ? "Cancel" : "Close");
    cancel.type = "button";
    cancel.onclick = () => close(false);
    row.append(cancel);
    if (confirm) {
      const ok = el("button", PRIMARY, confirm);
      ok.type = "button";
      ok.onclick = () => close(true);
      row.append(ok);
      setTimeout(() => ok.focus(), 0);
    }
    box.append(row);
    shade.append(box);
    shade.onclick = (e) => {
      if (e.target === shade) close(false);
    };
    document.addEventListener("keydown", onKey);
    document.body.append(shade);
  });
}

const WHAT: Record<string, string> = {
  "github.review": "Review on GitHub",
  "github.comment": "Comment on GitHub",
  "slack.post": "Slack message",
  "postgres.write": "Database change",
  "http.send": "API call",
  "jira.create": "New Jira issue",
  "jira.comment": "Jira comment",
  "jira.transition": "Jira status change",
};

const CONFIRM: Record<string, string> = {
  "postgres.write": "Run",
  "http.send": "Send",
};

/** Show exactly what will be posted and where; the person confirms here, never in the frame. */
async function confirmPost(d: Described): Promise<boolean> {
  if (!d.ok) throw new Error(d.error);
  const what = WHAT[d.tool] || "Message";
  return panel(
    d.label,
    (body) => {
      body.append(el("div", "color:var(--quiet,#71717a)", `${what} · ${d.where}`));
      if (d.verdict)
        body.append(el("div", "font-weight:600", VERDICT[d.verdict] || d.verdict));
      body.append(
        el(
          "pre",
          "margin:0;white-space:pre-wrap;word-break:break-word;max-height:45dvh;overflow:auto;border:1px solid var(--line,#d4d4d8);border-radius:8px;padding:10px;background:var(--well,#fafafa);font:13px/1.5 ui-monospace,monospace",
          d.body || "(no text)",
        ),
      );
    },
    d.tool === "github.review" && d.verdict ? `Post: ${VERDICT[d.verdict] || d.verdict}` : CONFIRM[d.tool] || "Post",
  );
}

const cancelled = (): never => {
  throw new Error("Not posted.");
};

/** The connect panel: GitHub, the company's own Postgres, HTTP APIs, Jira and notes. */
export async function openConnect(scope: string) {
  type Endpoint = { name: string; method: string; path: string; params: string[] };
  type State = {
    github: { status: string; label: string; login?: string | null; app: boolean };
    postgres: { status: string; label: string };
    http: { status: string; label: string };
    jira: { status: string; label: string };
    binding: { github?: { mode: string; repo: string } };
    automatic?: { name: string; label: string; on: boolean }[];
  };
  const [state, notes, endpoints] = await Promise.all([
    api<State>(`/api/connections?scope=${encodeURIComponent(scope)}`),
    api<{ notes: string }>("/api/connections/notes"),
    api<{ endpoints: Endpoint[] }>("/api/connections/http/endpoints").catch(() => ({ endpoints: [] as Endpoint[] })),
  ]);
  // A linked installation that cannot see the chosen repository is said plainly.
  const chosen = state.binding.github?.mode === "app" ? state.binding.github.repo : "";
  let missing = "";
  if (chosen && state.github.login)
    try {
      const { repos } = await api<{ repos: { name: string }[] }>("/api/connections/github/repos");
      if (!repos.some((r) => r.name.toLowerCase() === chosen.toLowerCase())) missing = chosen;
    } catch {
      missing = "";
    }
  const repo = el("input", "font:inherit;padding:8px;border:1px solid var(--line,#d4d4d8);border-radius:8px");
  repo.placeholder = "owner/name";
  repo.value = state.binding.github?.repo || "";
  const mode = el("select", "font:inherit;padding:8px;border:1px solid var(--line,#d4d4d8);border-radius:8px");
  for (const [value, text] of [
    ["app", "Connected GitHub (private repositories, can post)"],
    ["public", "Public repository, read only"],
  ]) {
    const option = el("option", "", text);
    option.value = value;
    mode.append(option);
  }
  mode.value = state.binding.github?.mode || (state.github.status === "connected" ? "app" : "public");
  const text = el("textarea", "font:inherit;min-height:120px;padding:8px;border:1px solid var(--line,#d4d4d8);border-radius:8px");
  text.value = notes.notes;
  text.placeholder = "Customers, how each uses the product, rules for reviews.";
  // Postgres: the connection string is sent once to the server and stored encrypted.
  const statusRow = (name: string, s: { status: string; label: string }) => {
    const line = el("div", "display:flex;gap:8px;align-items:center;flex-wrap:wrap");
    line.append(el("span", "", s.status === "connected" ? `${name}: connected (${s.label})` : `${name}: not connected`));
    return line;
  };
  const pg = el("input", "font:inherit;padding:8px;border:1px solid var(--line,#d4d4d8);border-radius:8px");
  pg.type = "password";
  pg.placeholder = "postgres://user:password@host:5432/database";
  pg.autocomplete = "off";
  // The HTTP API: base address, one header secret, and the endpoints apps may call.
  const httpUrl = el("input", "font:inherit;padding:8px;border:1px solid var(--line,#d4d4d8);border-radius:8px;width:100%");
  httpUrl.placeholder = "https://api.example.com";
  const httpHeader = el("input", "font:inherit;padding:8px;border:1px solid var(--line,#d4d4d8);border-radius:8px");
  httpHeader.value = "Authorization";
  const httpSecret = el("input", "font:inherit;padding:8px;border:1px solid var(--line,#d4d4d8);border-radius:8px;width:100%");
  httpSecret.type = "password";
  httpSecret.placeholder = "Bearer the-api-key";
  httpSecret.autocomplete = "off";
  const httpInternal = el("input", "");
  httpInternal.type = "checkbox";
  const httpLines = el(
    "textarea",
    "font:inherit;min-height:96px;padding:8px;border:1px solid var(--line,#d4d4d8);border-radius:8px",
  );
  httpLines.value = endpoints.endpoints
    .map((e) => `${e.name} ${e.method} ${e.path}${e.params.length ? ` [${e.params.join(", ")}]` : ""}`)
    .join("\n");
  httpLines.placeholder = "orders GET /v1/orders/{customer} [customer, limit]\nflag POST /v1/flag/{customer} [customer, note]";
  // Jira: site, email and API token.
  const jiraSite = el("input", "font:inherit;padding:8px;border:1px solid var(--line,#d4d4d8);border-radius:8px;width:100%");
  jiraSite.placeholder = "https://yourteam.atlassian.net";
  const jiraEmail = el("input", "font:inherit;padding:8px;border:1px solid var(--line,#d4d4d8);border-radius:8px;width:100%");
  jiraEmail.placeholder = "you@company.com";
  jiraEmail.type = "email";
  const jiraToken = el("input", "font:inherit;padding:8px;border:1px solid var(--line,#d4d4d8);border-radius:8px;width:100%");
  jiraToken.type = "password";
  jiraToken.placeholder = "API token from id.atlassian.com";
  jiraToken.autocomplete = "off";
  // Actions the app file allows to run by themselves stay off until the owner turns them on.
  const automatic = (state.automatic ?? []).map((a) => {
    const box = el("input", "");
    box.type = "checkbox";
    box.checked = a.on;
    box.value = a.name;
    const row = el("label", "display:flex;gap:8px;align-items:center");
    row.append(box, el("span", "", `${a.label}: post by itself when a review finishes`));
    return { box, row };
  });
  const row = (label: string, node: HTMLElement) => {
    const line = el("div", "display:grid;gap:4px");
    line.append(el("label", "font-weight:600", label), node);
    return line;
  };
  const saved = await panel(
    "Connections",
    (body) => {
      const gh = el("div", "display:flex;gap:8px;align-items:center;flex-wrap:wrap");
      gh.append(
        el(
          "span",
          "",
          state.github.login ? `GitHub: connected as @${state.github.login}` : state.github.status === "connected" ? "GitHub: connected" : "GitHub: not connected",
        ),
      );
      if (!state.github.app)
        gh.append(el("span", "opacity:.75", "GitHub is not set up on this server. Name a public repository below, read only."));
      else if (!state.github.login)
        body.append(
          el(
            "p",
            "margin:0;opacity:.8",
            "Click Connect GitHub. On GitHub, choose the account that owns the repository, pick the repository, and click Install. You come back here when it is done.",
          ),
        );
      if (missing)
        body.append(
          el(
            "p",
            "margin:0;color:var(--danger,#b91c1c)",
            `The Untl GitHub app cannot see ${missing} yet. Click Change, then add ${missing} under Repository access on GitHub.`,
          ),
        );
      if (state.github.app) {
        const link = el("button", BUTTON, state.github.login ? "Change" : "Connect GitHub");
        link.type = "button";
        link.onclick = async () => {
          const { url } = await api<{ url: string }>("/api/connections/github/install", {});
          window.location.assign(url);
        };
        gh.append(link);
      }
      body.append(gh, row("Repository", repo), row("GitHub mode", mode));
      body.append(statusRow("Postgres", state.postgres));
      body.append(row("Postgres connection string (read only, writes need an action)", pg));
      body.append(statusRow("HTTP API", state.http));
      const internalLine = el("label", "display:flex;gap:8px;align-items:center");
      internalLine.append(httpInternal, el("span", "", "This API is on our own network (internal addresses allowed, never cloud metadata)"));
      body.append(row("Base address", httpUrl), row("Header name", httpHeader), row("Header secret", httpSecret), internalLine);
      body.append(row("Endpoints (one per line)", httpLines));
      body.append(statusRow("Jira", state.jira));
      body.append(row("Jira site", jiraSite), row("Email", jiraEmail), row("API token", jiraToken));
      body.append(row("Company notes", text));
      if (automatic.length) {
        body.append(el("label", "font-weight:600", "Without asking"));
        for (const a of automatic) body.append(a.row);
      }
    },
    "Save",
  );
  if (!saved) return;
  try {
    await api(`/api/connections?scope=${encodeURIComponent(scope)}`, {
      github: repo.value.trim() ? { mode: mode.value, repo: repo.value.trim() } : null,
      auto: automatic.filter((a) => a.box.checked).map((a) => a.box.value),
    });
    if (pg.value.trim()) await api("/api/connections/postgres", { url: pg.value.trim() });
    const parsed: Endpoint[] = [];
    for (const line of httpLines.value.split("\n")) {
      const parts = line.trim().split(/\s+/);
      if (!parts[0]) continue;
      const params = (line.match(/\[([^\]]*)\]/)?.[1] ?? "").split(",").map((p) => p.trim()).filter(Boolean);
      parsed.push({ name: parts[0], method: (parts[1] ?? "GET").toUpperCase(), path: parts[2] ?? "/", params });
    }
    if (httpUrl.value.trim())
      await api("/api/connections/http", {
        url: httpUrl.value.trim(),
        header: httpHeader.value.trim(),
        secret: httpSecret.value.trim(),
        internal: httpInternal.checked,
        endpoints: parsed,
      });
    if (jiraSite.value.trim() && jiraEmail.value.trim() && jiraToken.value.trim())
      await api("/api/connections/jira", { site: jiraSite.value.trim(), email: jiraEmail.value.trim(), token: jiraToken.value.trim() });
    await api("/api/connections/notes", { notes: text.value });
  } catch (error) {
    notice(error instanceof Error ? error.message : "Some connections could not be saved.", scope);
    throw error;
  }
}

/** A bar on the host page when GitHub cannot be read, with the button that fixes it. */
function notice(text: string, scope: string) {
  document.getElementById("untl-hands-notice")?.remove();
  const bar = el(
    "div",
    "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:999;width:min(620px,calc(100% - 32px));display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:var(--paper,#fff);color:var(--ink,#18181b);border:1px solid var(--line,#d4d4d8);border-radius:10px;padding:10px 12px;font:14px/1.45 Geist,system-ui,sans-serif;box-shadow:0 6px 24px rgb(0 0 0 / .12)",
  );
  bar.id = "untl-hands-notice";
  bar.setAttribute("role", "status");
  const open = el("button", PRIMARY, "Open Connections");
  open.type = "button";
  open.onclick = () => {
    bar.remove();
    void openConnect(scope).catch(() => {});
  };
  const close = el("button", BUTTON, "Dismiss");
  close.type = "button";
  close.onclick = () => bar.remove();
  bar.append(el("span", "flex:1 1 260px", text), open, close);
  document.body.append(bar);
}

const needsConnect = (text: string) =>
  /Connect GitHub|Untl GitHub app cannot see|Choose a GitHub repository|Connect Postgres|Connect the HTTP API|Connect Jira/.test(text);

function hasHands(file: AppFile) {
  return !!(file.feeds?.length || file.actions?.length);
}

/** Hands for a draft preview: real rows, real reviews, real posts after a confirm. */
export function previewHands(file: AppFile, onConnected?: () => void): FrameHands {
  if (!hasHands(file)) return {};
  return {
    load: file.feeds?.length
      ? async () => {
          try {
            const reply = await api<{ records: LiveRecord[] }>("/api/hands/preview/feed", { feeds: file.feeds });
            return reply.records.map((r) => ({ ...r, at: Date.now(), updated: Date.now(), v: 1, ai: {} }));
          } catch (error) {
            const text = error instanceof Error ? error.message : "";
            if (needsConnect(text)) notice(text, "draft");
            throw error;
          }
        }
      : undefined,
    connect: () => void openConnect("draft").then(onConnected, () => {}),
    act: async (action, record) => {
      const body = {
        steps: file.steps as StepDef[],
        actions: file.actions,
        action,
        fields: record.fields,
        ai: record.ai || {},
      };
      const d = await api<Described>("/api/hands/preview/act", { ...body, dry: true });
      if (!(await confirmPost(d))) return cancelled();
      // The fingerprint of what the owner saw: the server refuses if it changed.
      const check = d.ok ? d.check : undefined;
      const reply = await api<{ done: RecordDone }>("/api/hands/preview/act", { ...body, check });
      return reply.done;
    },
  };
}

/** Hands for a launched app. Only the owner gets them; a guest's `untl.act` is refused. */
export function liveHands(appId: string, owner: boolean, onConnected?: () => void): FrameHands {
  if (!owner) return {};
  return {
    sync: async () => {
      const reply = await api<{ run?: string[]; errors?: string[] }>(`/api/apps/${appId}/feeds/sync`, {});
      const blocked = reply.errors?.find(needsConnect);
      if (blocked) notice(blocked, appId);
      return reply.run ?? [];
    },
    connect: () => void openConnect(appId).then(onConnected, () => {}),
    act: async (action, record) => {
      const d = await api<Described>(`/api/apps/${appId}/act`, { action, id: record.id, dry: true });
      if (!(await confirmPost(d))) return cancelled();
      const check = d.ok ? d.check : undefined;
      const reply = await api<{ record: LiveRecord }>(`/api/apps/${appId}/act`, { action, id: record.id, check });
      return reply.record?.done?.[action] || { status: "failed", error: "No result came back." };
    },
  };
}
