// The connect flow's catalogue: suggested sources per job, the full catalogue,
// read-only database snippets and small naming helpers. No secrets live here.

export type FlowKind =
  | "database"
  | "openapi"
  | "mcp"
  | "genie"
  | "sheets"
  | "fireflies"
  | "slack"
  | "csv"
  | "json"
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

export type SourceEntry = {
  id: string;
  title: string;
  line: string;
  category: string;
  /** Which connect flow opens it. Null means Untl cannot connect it yet. */
  flow: FlowKind | null;
  /** The health id this source reports under, when it is connectable. */
  health?: string;
};

export const JOBS: { id: string; label: string; hint: string }[] = [
  { id: "sales-poc", label: "Sales POC", hint: "A proof for a prospect" },
  { id: "partner-portal", label: "Partner portal", hint: "A shared space for partners" },
  { id: "ops-console", label: "Ops console", hint: "A daily tool for operations" },
  { id: "other", label: "Something else", hint: "Any other app" },
];

export const CATALOGUE: SourceEntry[] = [
  { id: "hubspot", title: "HubSpot", line: "Companies, contacts or deals with stage, as a list you can refresh.", category: "CRM", flow: "hubspot", health: "hubspot" },
  { id: "salesforce", title: "Salesforce", line: "Accounts, opportunities or contacts through one fixed read-only query.", category: "CRM", flow: "salesforce", health: "salesforce" },
  { id: "pipedrive", title: "Pipedrive", line: "Deals, people and activities.", category: "CRM", flow: null },
  { id: "zoho", title: "Zoho CRM", line: "Leads, contacts and deals.", category: "CRM", flow: null },
  { id: "zendesk", title: "Zendesk", line: "Up to 100 recent support tickets you can refresh.", category: "Support", flow: "zendesk", health: "zendesk" },
  { id: "intercom", title: "Intercom", line: "Up to 100 recent conversations, newest first.", category: "Support", flow: "intercom", health: "intercom" },
  { id: "freshdesk", title: "Freshdesk", line: "Tickets, agents and groups.", category: "Support", flow: null },
  { id: "linear", title: "Linear", line: "Up to 200 issues with state, team and assignee.", category: "Support", flow: "linear", health: "linear" },
  { id: "notion", title: "Notion", line: "Up to 200 rows from one database, one field per property.", category: "Docs and tables", flow: "notion", health: "notion" },
  { id: "airtable", title: "Airtable", line: "Up to 200 records from one table in one base.", category: "Docs and tables", flow: "airtable", health: "airtable" },
  { id: "postgres", title: "Postgres", line: "Paste a read-only connection string or make a read-only user.", category: "Databases", flow: "database", health: "postgres" },
  { id: "mysql", title: "MySQL", line: "Connect one table with a read-only user. Refresh it any time.", category: "Databases", flow: "mysql", health: "mysql" },
  { id: "snowflake", title: "Snowflake", line: "Connect with a read-only user and scan the schema.", category: "Databases", flow: "database", health: "snowflake" },
  { id: "genie", title: "Databricks Genie", line: "Ask a Genie space one question and keep the answer table.", category: "Databases", flow: "genie" },
  { id: "bigquery", title: "BigQuery", line: "Up to 200 rows from one table with a service account.", category: "Databases", flow: "bigquery", health: "bigquery" },
  { id: "sheets", title: "Google Sheets", line: "Read one range from one spreadsheet.", category: "Files and sheets", flow: "sheets" },
  { id: "csv", title: "CSV file", line: "Upload or paste a CSV. The first row is the column names.", category: "Files and sheets", flow: "csv" },
  { id: "json", title: "JSON", line: "Paste a JSON array of records.", category: "Files and sheets", flow: "json" },
  { id: "redshift", title: "Redshift", line: "Warehouse tables and views.", category: "Analytics", flow: null },
  { id: "amplitude", title: "Amplitude", line: "Product events and funnels.", category: "Analytics", flow: null },
  { id: "mixpanel", title: "Mixpanel", line: "Events and user profiles.", category: "Analytics", flow: null },
  { id: "posthog", title: "PostHog", line: "One record per event in the last 30 days, with counts and people.", category: "Analytics", flow: "posthog", health: "posthog" },
  { id: "stripe", title: "Stripe", line: "Customers or subscriptions with a restricted key.", category: "Payments", flow: "stripe", health: "stripe" },
  { id: "chargebee", title: "Chargebee", line: "Subscriptions and invoices.", category: "Payments", flow: null },
  { id: "slack", title: "Slack channels", line: "Keep messages from chosen channels. Read only.", category: "Communication", flow: "slack", health: "slack" },
  { id: "fireflies", title: "Fireflies calls", line: "Keep recent meetings as call records you can refresh.", category: "Communication", flow: "fireflies", health: "fireflies" },
  { id: "gong", title: "Gong", line: "Up to 200 calls from the last 30 days.", category: "Communication", flow: "gong", health: "gong" },
  { id: "gmail", title: "Gmail", line: "Threads and messages from a mailbox.", category: "Communication", flow: null },
  { id: "openapi", title: "Your product API", line: "Paste an OpenAPI 3 URL. Untl lists GET endpoints that return records.", category: "Anything else", flow: "openapi", health: "openapi" },
  { id: "mcp", title: "MCP server", line: "Connect a remote MCP server and turn one read tool into a list.", category: "Anything else", flow: "mcp", health: "mcp" },
];

export const SUGGESTED: Record<string, string[]> = {
  "sales-poc": ["hubspot", "salesforce", "postgres", "snowflake", "sheets", "openapi"],
  "partner-portal": ["hubspot", "salesforce", "stripe", "postgres", "sheets", "openapi"],
  "ops-console": ["postgres", "snowflake", "zendesk", "linear", "slack", "openapi"],
  other: ["postgres", "sheets", "csv", "slack", "openapi", "mcp"],
};

export const jobLabel = (id: string | null | undefined): string =>
  JOBS.find((j) => j.id === id)?.label ?? "Something else";

export type Engine = "postgres" | "mysql" | "snowflake";

export const ENGINES: { id: Engine; label: string; liveTest: boolean }[] = [
  { id: "postgres", label: "Postgres", liveTest: true },
  { id: "mysql", label: "MySQL", liveTest: false },
  { id: "snowflake", label: "Snowflake", liveTest: true },
];

/** A strong random password, made in the browser. Avoids quotes and backslashes. */
export function generatePassword(): string {
  const sets = [
    "ABCDEFGHJKLMNPQRSTUVWXYZ",
    "abcdefghijkmnopqrstuvwxyz",
    "23456789",
    "!#%+-_=?@",
  ];
  const all = sets.join("");
  const bytes = new Uint32Array(24);
  crypto.getRandomValues(bytes);
  const chars: string[] = [];
  sets.forEach((set, i) => chars.push(set[bytes[i] % set.length]));
  for (let i = sets.length; i < bytes.length; i++)
    chars.push(all[bytes[i] % all.length]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = bytes[i] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

/** A ready SQL snippet that creates a read-only user with this password. */
export function readOnlySnippet(engine: Engine, password: string): string {
  const pw = password.replace(/'/g, "");
  if (engine === "postgres") {
    return `-- Run as a database admin. The user can only read.
CREATE ROLE untl_reader LOGIN PASSWORD '${pw}';
GRANT CONNECT ON DATABASE yourdb TO untl_reader;
GRANT USAGE ON SCHEMA public TO untl_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO untl_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO untl_reader;`;
  }
  if (engine === "mysql") {
    return `-- Run as a database admin. The user can only read.
CREATE USER 'untl_reader'@'%' IDENTIFIED BY '${pw}';
GRANT SELECT ON yourdb.* TO 'untl_reader'@'%';`;
  }
  return `-- Run as a database admin. The user can only read.
CREATE ROLE UNTL_READER;
CREATE USER untl_reader PASSWORD='${pw}' DEFAULT_ROLE=UNTL_READER;
GRANT USAGE ON DATABASE yourdb TO ROLE UNTL_READER;
GRANT USAGE ON SCHEMA yourdb.public TO ROLE UNTL_READER;
GRANT SELECT ON ALL TABLES IN SCHEMA yourdb.public TO ROLE UNTL_READER;
GRANT ROLE UNTL_READER TO USER untl_reader;`;
}

export function connectionString(engine: Engine, password: string): string {
  const pw = encodeURIComponent(password);
  if (engine === "postgres")
    return `postgres://untl_reader:${pw}@your-host:5432/yourdb?sslmode=require`;
  if (engine === "mysql") return `mysql://untl_reader:${pw}@your-host:3306/yourdb`;
  return `snowflake user untl_reader, password ${password}, database yourdb, host your-account.snowflake.com`;
}

/** One object name from a raw list name: singular, title case. */
export function proposeName(raw: string): string {
  const words = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  if (words.length === 0) return "Records";
  const last = words[words.length - 1];
  if (last.length > 3 && last.endsWith("ies"))
    words[words.length - 1] = last.slice(0, -3) + "y";
  else if (
    last.length > 3 &&
    /(?:s|x|z|ch|sh)es$/.test(last)
  )
    words[words.length - 1] = last.slice(0, -2);
  else if (last.length > 1 && last.endsWith("s") && !last.endsWith("ss"))
    words[words.length - 1] = last.slice(0, -1);
  return words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ")
    .slice(0, 60);
}

/** Plural of an object name for a sentence such as "Account has many Deals". */
export function pluralName(name: string): string {
  const m = name.match(/^(.*?)([A-Za-z]+)$/)?.slice(1);
  if (!m || m.length < 2) return name;
  const [head, last] = m;
  if (last.length > 3 && /ies$/i.test(last)) return name;
  if (/(?:s|x|z|ch|sh)$/i.test(last)) return head + last + "es";
  if (last.length > 1 && /[^aeiou]y$/i.test(last))
    return head + last.slice(0, -1) + "ies";
  return head + last + "s";
}
