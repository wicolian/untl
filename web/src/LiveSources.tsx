import { Select } from "@/ui/Select";
import { useEffect, useId, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { AlertTriangle, Check, Hash, KeyRound, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { api } from "./api";
import type { DataRow } from "./v2types";

export type ExtraLive =
  | "hubspot"
  | "salesforce"
  | "zendesk"
  | "intercom"
  | "stripe"
  | "linear"
  | "notion"
  | "airtable"
  | "mysql"
  | "bigquery"
  | "posthog"
  | "gong";

export type Live = "fireflies" | "slack" | ExtraLive;

export const EXTRA_LIVE: ExtraLive[] = [
  "hubspot",
  "salesforce",
  "zendesk",
  "intercom",
  "stripe",
  "linear",
  "notion",
  "airtable",
  "mysql",
  "bigquery",
  "posthog",
  "gong",
];

export function isLiveSource(id: string): id is Live {
  return id === "fireflies" || id === "slack" || EXTRA_LIVE.includes(id as ExtraLive);
}

export function isExtraLive(id: string): id is ExtraLive {
  return EXTRA_LIVE.includes(id as ExtraLive);
}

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

type FieldSpec = {
  name: string;
  label: string;
  placeholder?: string;
  hint?: string;
  secret?: boolean;
  multiline?: boolean;
  options?: { value: string; label: string }[];
  defaultValue?: string;
};

type ExtraCopy = {
  title: string;
  sub: string;
  steps: string[];
  scopes?: string;
  reads: string;
  name: string;
  connect: FieldSpec[];
  pull: FieldSpec[];
  preview: (r: DataRow) => { strong: string; quiet: string };
};

const field = (
  name: string,
  label: string,
  placeholder: string,
  extra: Partial<FieldSpec> = {},
): FieldSpec => ({ name, label, placeholder, ...extra });

const choose = (
  name: string,
  label: string,
  options: [string, string][],
  defaultValue: string,
): FieldSpec => ({
  name,
  label,
  options: options.map(([value, text]) => ({ value, label: text })),
  defaultValue,
});

const EXTRA: Record<ExtraLive, ExtraCopy> = {
  hubspot: {
    title: "Connect HubSpot",
    sub: "Companies, contacts or deals from your CRM, each as one list you can refresh.",
    steps: [
      "In HubSpot, open Settings, Integrations, Private apps.",
      "Create a private app with the CRM read scopes listed below.",
      "Copy its access token (it starts with pat-) and paste it below.",
    ],
    scopes:
      "crm.objects.companies.read, crm.objects.contacts.read, crm.objects.deals.read and crm.objects.deals.schemas.read.",
    reads: "Untl reads up to 200 records. It never changes a record.",
    name: "deals",
    connect: [field("token", "Private app token", "pat-na1-…", { secret: true })],
    pull: [
      choose(
        "object",
        "HubSpot object",
        [
          ["deals", "Deals"],
          ["companies", "Companies"],
          ["contacts", "Contacts"],
        ],
        "deals",
      ),
    ],
    preview: (r) => ({
      strong: String(r.name || `${r.first_name ?? ""} ${r.last_name ?? ""}`.trim() || r.id || ""),
      quiet: String(r.stage ?? r.email ?? r.domain ?? r.industry ?? ""),
    }),
  },
  salesforce: {
    title: "Connect Salesforce",
    sub: "Accounts, opportunities or contacts through one fixed read-only query per object.",
    steps: [
      "Create a connected app or use an access token for a user who can read Accounts, Opportunities and Contacts.",
      "Copy the access token.",
      "Find your instance URL, such as https://yourorg.my.salesforce.com.",
    ],
    reads: "Untl runs one fixed SOQL query per object. It never sends your own SOQL.",
    name: "opportunities",
    connect: [
      field("token", "Access token", "Paste the access token", { secret: true }),
      field("instance_url", "Instance URL", "https://yourorg.my.salesforce.com"),
    ],
    pull: [
      choose(
        "object",
        "Salesforce object",
        [
          ["Opportunity", "Opportunities"],
          ["Account", "Accounts"],
          ["Contact", "Contacts"],
        ],
        "Opportunity",
      ),
    ],
    preview: (r) => ({
      strong: String(r.name || r.id || ""),
      quiet: String(r.stage ?? r.industry ?? r.email ?? ""),
    }),
  },
  zendesk: {
    title: "Connect Zendesk",
    sub: "Up to 100 recent tickets, most recently updated first, one record per ticket.",
    steps: [
      "In Zendesk Admin Center, open Apps and integrations, APIs, Zendesk API.",
      "Create an API token.",
      "Paste your agent email, the token and your subdomain only (acme from acme.zendesk.com).",
    ],
    reads: "Untl reads up to 100 tickets. It never updates or replies to one.",
    name: "tickets",
    connect: [
      field("subdomain", "Subdomain", "acme"),
      field("email", "Agent email", "you@company.com"),
      field("token", "API token", "Paste the API token", { secret: true }),
    ],
    pull: [],
    preview: (r) => ({
      strong: String(r.subject || r.id || ""),
      quiet: String(r.status ?? "") + (r.priority ? `, ${r.priority}` : ""),
    }),
  },
  intercom: {
    title: "Connect Intercom",
    sub: "Up to 100 recent conversations, newest first, one record per conversation.",
    steps: [
      "In Intercom, open Settings, Developers.",
      "Copy an access token with read_conversations.",
      "Paste it below.",
    ],
    reads: "Untl reads up to 100 conversations. It never sends or changes a message.",
    name: "conversations",
    connect: [field("token", "Access token", "Paste the access token", { secret: true })],
    pull: [],
    preview: (r) => ({
      strong: String(r.title || r.id || ""),
      quiet: String(r.author_name ?? r.state ?? ""),
    }),
  },
  stripe: {
    title: "Connect Stripe",
    sub: "Customers or subscriptions with a restricted key, one record per item.",
    steps: [
      "In the Stripe Dashboard, open Developers, API keys.",
      "Create a restricted key with read access to Customers and Subscriptions.",
      "Paste the restricted key (it starts with rk_).",
    ],
    reads: "Untl sends GET requests only. It never charges or changes a customer.",
    name: "subscriptions",
    connect: [
      field("token", "Restricted key", "rk_live_…", { secret: true }),
    ],
    pull: [
      choose(
        "object",
        "Stripe object",
        [
          ["subscriptions", "Subscriptions"],
          ["customers", "Customers"],
        ],
        "subscriptions",
      ),
    ],
    preview: (r) => ({
      strong: String(r.name || r.customer_id || r.id || ""),
      quiet: String(r.status ?? r.email ?? ""),
    }),
  },
  linear: {
    title: "Connect Linear",
    sub: "Up to 200 issues, one record per issue, with state, team and assignee.",
    steps: [
      "In Linear, open Settings, Security and access (API).",
      "Create a personal API key.",
      "Paste it below.",
    ],
    reads: "Untl reads up to 200 issues. It never creates or changes an issue.",
    name: "issues",
    connect: [field("token", "Personal API key", "lin_api_…", { secret: true })],
    pull: [choose("team", "Team", [], "")],
    preview: (r) => ({
      strong: String(r.identifier ? `${r.identifier} ${r.title ?? ""}` : r.title || r.id || ""),
      quiet: [r.state, r.priority].filter(Boolean).join(", "),
    }),
  },
  notion: {
    title: "Connect a Notion database",
    sub: "Up to 200 rows from one Notion database, with one field per property.",
    steps: [
      "In Notion, create an internal integration and copy its token.",
      "In Notion, share the database with the integration.",
      "Paste the token and the database id (a 32-character UUID from the database URL).",
    ],
    reads: "Untl reads up to 200 pages. It never edits a page.",
    name: "pages",
    connect: [field("token", "Integration token", "ntn_…", { secret: true })],
    pull: [field("database_id", "Database id", "1f2e3d4c5b6a79880716253443526170")],
    preview: (r) => ({
      strong: String(r.Name ?? r.name ?? r.id ?? ""),
      quiet: String(r.last_edited_time ?? ""),
    }),
  },
  airtable: {
    title: "Connect an Airtable table",
    sub: "Up to 200 records from one table in one base, with one field per column.",
    steps: [
      "In Airtable Builder hub, create a personal access token with data.records:read for the base.",
      "Copy the token.",
      "Copy the base id (it starts with app) and the table name or id from the table URL.",
    ],
    reads: "Untl reads up to 200 records. It never writes to Airtable.",
    name: "records",
    connect: [field("token", "Personal access token", "pat…", { secret: true })],
    pull: [
      field("base_id", "Base id", "appXXXXXXXXXXXXXX"),
      field("table", "Table name or id", "Leads"),
    ],
    preview: (r) => {
      const keys = Object.keys(r).filter((k) => k !== "id" && k !== "created_time");
      const first = keys[0];
      return {
        strong: first ? String(r[first] ?? r.id ?? "") : String(r.id ?? ""),
        quiet: keys[1] ? String(r[keys[1]] ?? "") : "",
      };
    },
  },
  mysql: {
    title: "Connect a MySQL table",
    sub: "Up to 200 rows from one table or view, inside a read-only transaction.",
    steps: [
      "Create a read-only user: GRANT SELECT ON yourdb.* TO 'untl_reader'@'%';",
      "Paste the connection string, such as mysql://untl_reader:password@your-host:3306/yourdb.",
      "TLS is required for every non-local host. Query strings are not accepted.",
    ],
    reads: "Untl reads up to 200 rows from one table. It never writes.",
    name: "rows",
    connect: [
      field(
        "url",
        "Connection string",
        "mysql://untl_reader:password@your-host:3306/yourdb",
        { secret: true },
      ),
    ],
    pull: [choose("table", "Table", [], "")],
    preview: (r) => {
      const keys = Object.keys(r).slice(0, 2);
      return {
        strong: keys[0] ? String(r[keys[0]] ?? "") : "",
        quiet: keys[1] ? `${keys[1]}: ${r[keys[1]] ?? ""}` : "",
      };
    },
  },
  bigquery: {
    title: "Connect BigQuery",
    sub: "Up to 200 rows from one table through one fixed SELECT on the server.",
    steps: [
      "In Google Cloud, create a service account with BigQuery read access (for example BigQuery Data Viewer).",
      "Create a JSON key for the service account and download it.",
      "Paste the whole JSON key file, then enter the dataset and table to read.",
    ],
    reads: "Untl runs one fixed SELECT with a 200 row cap. It never sends your SQL.",
    name: "rows",
    connect: [
      field("token", "Service account JSON key", "{ \"type\": \"service_account\", … }", {
        secret: true,
        multiline: true,
      }),
    ],
    pull: [
      field("dataset", "Dataset", "analytics"),
      field("table", "Table", "events"),
    ],
    preview: (r) => {
      const keys = Object.keys(r).slice(0, 2);
      return {
        strong: keys[0] ? String(r[keys[0]] ?? "") : "",
        quiet: keys[1] ? `${keys[1]}: ${r[keys[1]] ?? ""}` : "",
      };
    },
  },
  posthog: {
    title: "Connect PostHog",
    sub: "A summary from the last 30 days, per event or per company or group, with counts and distinct people.",
    steps: [
      "In PostHog, open Account settings, Personal API keys.",
      "Create a key with Query Read permission for the project.",
      "Paste the key (it starts with phx_) and pick us or eu. Untl lists the projects the key can read.",
    ],
    reads: "Untl runs one fixed summary query. It never changes a project.",
    name: "events",
    connect: [
      field("token", "Personal API key", "phx_…", { secret: true }),
      choose(
        "region",
        "Region",
        [
          ["us", "US (us.posthog.com)"],
          ["eu", "EU (eu.posthog.com)"],
        ],
        "us",
      ),
    ],
    pull: [
      choose("project_id", "Project", [], ""),
      choose(
        "breakdown",
        "Summarize by",
        [
          ["event", "Events"],
          ["group", "Companies or groups (group analytics)"],
        ],
        "event",
      ),
      field("group_index", "Group type index", "0", {
        defaultValue: "0",
        hint: "0 is usually companies. Check PostHog group analytics settings for the index.",
      }),
    ],
    preview: (r) => ({
      strong: String(r.company ?? r.event ?? ""),
      quiet: `${r.events ?? ""} events, ${r.people ?? ""} people`,
    }),
  },
  gong: {
    title: "Connect Gong",
    sub: "Up to 200 calls from the last 30 days, one record per call.",
    steps: [
      "In Gong, open Company settings, API.",
      "Copy the API access key and the access key secret.",
      "Paste both below.",
    ],
    reads: "Untl reads calls from the last 30 days. It never changes a call.",
    name: "calls",
    connect: [
      field("access_key", "Access key", "Paste the access key"),
      field("access_key_secret", "Access key secret", "Paste the access key secret", {
        secret: true,
      }),
    ],
    pull: [],
    preview: (r) => ({
      strong: String(r.title || r.id || ""),
      quiet: String(r.started ?? ""),
    }),
  },
};

const COPY: Record<
  "fireflies" | "slack",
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

function SpecField({
  spec,
  id,
  value,
  onChange,
  disabled,
}: {
  spec: FieldSpec;
  id: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const control = spec.options ? (
    <Select
      id={id}
      className="cx-input"
      value={value}
      disabled={disabled}
      onValueChange={(nextValue) => onChange(nextValue)}
    >
      {spec.defaultValue === "" && <option value="">Pick one</option>}
      {spec.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Select>
  ) : spec.multiline ? (
    <textarea
      id={id}
      className="cx-input cx-textarea"
      value={value}
      placeholder={spec.placeholder}
      spellCheck={false}
      autoComplete="off"
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  ) : spec.secret ? (
    <div className="cx-secret">
      <KeyRound size={15} className="cx-quiet-icon" />
      <Input
        id={id}
        className="cx-secret-input border-0 shadow-none focus-visible:ring-0"
        type="password"
        value={value}
        placeholder={spec.placeholder}
        spellCheck={false}
        autoComplete="off"
        data-1p-ignore
        data-lpignore="true"
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  ) : (
    <Input
      id={id}
      className="cx-input"
      value={value}
      placeholder={spec.placeholder}
      spellCheck={false}
      autoComplete="off"
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  );
  return (
    <div className="cx-field" key={spec.name}>
      <Label htmlFor={id}>{spec.label}</Label>
      {control}
      {spec.hint && <p className="cx-hint">{spec.hint}</p>}
    </div>
  );
}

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
  const extra = isExtraLive(provider) ? EXTRA[provider] : null;
  const simpleCopy = extra ? null : COPY[provider as "fireflies" | "slack"];
  const copy = extra ?? simpleCopy!;
  const [status, setStatus] = useState<Status | null>(null);
  const [token, setToken] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [pullValues, setPullValues] = useState<Record<string, string>>({});
  const [tables, setTables] = useState<string[] | null>(null);
  const [teams, setTeams] = useState<{ id: string; name: string; key: string }[] | null>(null);
  const [projects, setProjects] = useState<{ id: string; name: string }[] | null>(null);
  const [projectError, setProjectError] = useState("");
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Pulled | null>(null);

  useEffect(() => {
    api<Record<string, Status>>("/api/connected")
      .then((all) => setStatus(all[provider] ?? { status: "missing", label: "" }))
      .catch(() => setStatus({ status: "missing", label: "" }));
    return () => {
      setToken("");
      setValues({});
      setPullValues({});
    };
  }, [provider]);

  const connected = status?.status === "connected";

  useEffect(() => {
    if (!connected || provider !== "slack") return;
    api<{ channels: Channel[] }>("/api/connected/slack/channels")
      .then((r) => setChannels(r.channels))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [connected, provider]);

  useEffect(() => {
    if (!connected || provider !== "mysql") return;
    api<{ tables: string[] }>("/api/connected/mysql/tables")
      .then((r) => setTables(r.tables))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [connected, provider]);

  useEffect(() => {
    if (!connected || provider !== "linear") return;
    api<{ teams: { id: string; name: string; key: string }[] }>("/api/connected/linear/teams")
      .then((r) => setTeams(r.teams))
      .catch((e) => {
        setTeams([]);
        setError(e instanceof Error ? e.message : String(e));
      });
  }, [connected, provider]);

  useEffect(() => {
    if (!connected || provider !== "posthog") return;
    setProjects(null);
    setProjectError("");
    api<{ projects: { id: string; name: string }[] }>("/api/connected/posthog/projects")
      .then((r) => setProjects(r.projects))
      .catch((e) => {
        setProjects([]);
        setProjectError(e instanceof Error ? e.message : String(e));
      });
  }, [connected, provider]);

  // Defaults for the pull inputs (for example the object picker) once connected.
  useEffect(() => {
    if (!connected || !extra) return;
    setPullValues((prev) => {
      const next = { ...prev };
      for (const spec of extra.pull) {
        if (next[spec.name] === undefined && spec.defaultValue !== undefined) {
          next[spec.name] = spec.defaultValue;
        }
      }
      return next;
    });
  }, [connected, extra]);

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
    if (!extra) {
      const secret = token.trim();
      if (!secret) return;
      void work("test", async () => {
        const out = await api<{ label: string }>(`/api/connected/${provider}`, {
          token: secret,
        });
        // Keep the key in the field when the test fails.
        setToken("");
        setStatus({ status: "connected", label: out.label });
      });
      return;
    }
    const body: Record<string, string> = {};
    for (const spec of extra.connect) {
      const raw = (values[spec.name] ?? spec.defaultValue ?? "").trim();
      if (!raw) {
        setError(`Fill in ${spec.label}.`);
        return;
      }
      body[spec.name] = raw;
    }
    void work("test", async () => {
      const out = await api<{ label: string }>(`/api/connected/${provider}`, body);
      setValues({});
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
      setTables(null);
      setPullValues({});
    });

  const pull = () =>
    work("pull", async () => {
      if (!extra) {
        const out = await api<Pulled>(`/api/connected/${provider}/pull`, provider === "slack" ? { channels: picked } : {});
        setPreview(out);
        return;
      }
      const body: Record<string, string> = {};
      for (const spec of extra.pull) {
        const raw = (pullValues[spec.name] ?? "").trim();
        if (!raw) {
          // Linear reads every team unless one is picked.
          if (provider === "linear" && spec.name === "team") continue;
          // The group index only matters when summarizing by group.
          if (provider === "posthog" && spec.name === "group_index" && pullValues.breakdown !== "group") continue;
          setError(`Fill in ${spec.label}.`);
          return;
        }
        if (provider === "posthog" && spec.name === "group_index" && pullValues.breakdown !== "group") continue;
        body[spec.name] = raw;
      }
      const out = await api<Pulled>(`/api/connected/${provider}/pull`, body);
      setPreview(out);
    });

  const pullReady = extra
    ? extra.pull.every((spec) => {
        if (provider === "mysql" && spec.name === "table") return !!pullValues.table;
        if (provider === "linear" && spec.name === "team") return true;
        if (provider === "posthog" && spec.name === "group_index" && pullValues.breakdown !== "group") return true;
        return (pullValues[spec.name] ?? "").trim() !== "";
      })
    : provider === "fireflies" || picked.length > 0;

  const pullField = (spec: FieldSpec) => {
    if (provider === "posthog" && spec.name === "group_index" && pullValues.breakdown !== "group") {
      return null;
    }
    if (provider === "posthog" && spec.name === "project_id" && projects && projects.length > 0) {
      const id = `${uid}-pull-project_id`;
      return (
        <div className="cx-field" key={spec.name}>
          <Label htmlFor={id}>Project</Label>
          <Select
            id={id}
            className="cx-input"
            value={pullValues.project_id ?? ""}
            disabled={busy !== ""}
            onValueChange={(v) => setPullValues((p) => ({ ...p, project_id: v }))}
          >
            <option value="">Pick a project</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.id})
              </option>
            ))}
          </Select>
          <p className="cx-hint">Projects this key can read.</p>
        </div>
      );
    }
    const dynamic =
      provider === "mysql" && spec.name === "table"
        ? {
            ...spec,
            options: (tables ?? []).map((t) => ({ value: t, label: t })),
            hint:
              tables === null
                ? "Loading tables…"
                : tables.length === 0
                  ? "No tables found for this user."
                  : "One table or view from your database.",
          }
        : provider === "linear" && spec.name === "team"
          ? {
              ...spec,
              options: [
                { value: "", label: "All teams" },
                ...(teams ?? []).map((t) => ({
                  value: t.id,
                  label: t.key ? `${t.name} (${t.key})` : t.name,
                })),
              ],
              hint:
                teams === null
                  ? "Loading teams…"
                  : "Issues from one team, or from every team you can read.",
            }
          : provider === "posthog" && spec.name === "project_id"
            ? {
                ...spec,
                hint:
                  projects === null
                    ? "Loading projects…"
                    : projectError
                      ? `Could not list projects (${projectError}). Enter the project id.`
                      : "No projects found for this key. Enter the project id.",
              }
            : spec;
    return (
      <SpecField
        key={spec.name}
        spec={dynamic}
        id={`${uid}-pull-${spec.name}`}
        value={pullValues[spec.name] ?? dynamic.defaultValue ?? ""}
        disabled={busy !== ""}
        onChange={(v) => setPullValues((p) => ({ ...p, [spec.name]: v }))}
      />
    );
  };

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
          {extra ? (
            extra.connect.map((spec) => (
              <SpecField
                key={spec.name}
                spec={spec}
                id={`${uid}-${spec.name}`}
                value={values[spec.name] ?? spec.defaultValue ?? ""}
                disabled={busy !== ""}
                onChange={(v) => setValues((p) => ({ ...p, [spec.name]: v }))}
              />
            ))
          ) : (
            <div className="cx-field">
              <Label htmlFor={`${uid}-key`}>{simpleCopy!.keyLabel}</Label>
              <div className="cx-secret">
                <KeyRound size={15} className="cx-quiet-icon" />
                <Input
                  id={`${uid}-key`}
                  className="cx-secret-input border-0 shadow-none focus-visible:ring-0"
                  type="password"
                  value={token}
                  placeholder={simpleCopy!.placeholder}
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
          )}
          <footer className="cx-dialog-foot">
            <span className="cx-quiet">{copy.reads}</span>
            <Button type="submit" disabled={busy !== ""}>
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
          {extra && extra.pull.length > 0 && (
            <div className="cx-live-pull">{extra.pull.map(pullField)}</div>
          )}
          {preview && (
            <div className="cx-live-preview" aria-label="First records">
              <p className="cx-quiet">
                {preview.rows.length} records. First{" "}
                {Math.min(3, preview.rows.length)}:
              </p>
              <ul>
                {preview.rows.slice(0, 3).map((r, i) => {
                  const line = extra
                    ? extra.preview(r)
                    : {
                        strong: String(
                          provider === "fireflies"
                            ? (r.title ?? "")
                            : `${r.channel ?? ""} ${r.author ?? ""}`,
                        ),
                        quiet: String(
                          provider === "fireflies"
                            ? (r.date ?? "")
                            : (r.text ?? ""),
                        ).slice(0, 120),
                      };
                  return (
                    <li key={i}>
                      <strong>{line.strong}</strong>{" "}
                      <span className="cx-quiet">{line.quiet}</span>
                    </li>
                  );
                })}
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
              <Button onClick={pull} disabled={!pullReady || busy !== ""}>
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
