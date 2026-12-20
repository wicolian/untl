export type Provider =
  | "genie"
  | "sheets"
  | "snowflake"
  | "csv"
  | "json"
  | "result"
  | "product"
  | "fireflies"
  | "slack"
  | "openapi"
  | "mcp"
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
export type DataRow = Record<string, string | number | boolean | null>;
export type Dataset = {
  id: string;
  name: string;
  provider: Provider;
  description: string;
  fields: string[];
  rows: DataRow[];
  key: string;
  createdAt: number;
  origin: string;
  refreshedAt?: number;
};
export type Edge = {
  id: string;
  fromId: string;
  fromField: string;
  toId: string;
  toField: string;
  label: string;
};
export type ProductView = {
  id: string;
  name: string;
  description: string;
  fields: string[];
  key: string;
  feedback: boolean;
  version: number;
  updatedAt: number | null;
  datasetId: string | null;
  revision: string;
  pending: number;
  delivered: number;
  expiresAt: number;
  params?: string[];
  requests?: LiveRequest[];
};
export type LiveRequest = {
  id: string;
  query: string;
  params: Record<string, string | number | boolean | null>;
  deadline: number;
  rowBudget: number;
  createdAt: number;
  status: string;
  completedAt: number | null;
  durationMs: number | null;
  rowsReturned: number | null;
  changed: number;
  error: string | null;
};
export type ContextData = {
  products?: ProductView[];
  datasets: Dataset[];
  edges: Edge[];
};
export type Selection = { id: string; fields: string[] };
export type Snapshot = {
  data: Record<string, DataRow[]>;
  links: {
    from: string;
    fromField: string;
    to: string;
    toField: string;
    label: string;
  }[];
};
export type SharedState = Record<string, unknown>;
export type Receipt = {
  source: "nexus" | "byok" | "operator";
  provider: string;
  kind: string;
  requested: string;
  model: string;
  priorModels?: string[];
  externalCalls?: number;
  promptTokens: number;
  completionTokens: number;
  tokens: number;
  ms: number;
  ultrafast: boolean;
  costUsd?: number;
  at: number;
  /** Why a backup model answered instead of Nexus Auto. */
  fallback?: string;
};
export type NexusStatus = {
  state: "closed" | "open";
  reason?: string;
  retryInSeconds?: number;
  text?: string;
};
export type ReceiptsData = {
  nexus?: NexusStatus;
  receipts: Receipt[];
  totals: {
    calls: number;
    tokens: number;
    promptTokens: number;
    completionTokens: number;
    costUsd?: number;
    models: { model: string; source: string; calls: number }[];
  };
};
export type Sketch = {
  title: string;
  html: string;
  model: string;
  tokens: number;
  receipt?: Receipt;
  agentDraftId?: string;
  // Optional server action: source that defines handle(input, state, data, links).
  server?: string;
  // Optional AI steps that run on records inside the app.
  steps?: import("./liveTypes").StepDef[];
  aiLimit?: number;
  // The canonical `.untl.html` file when the draft came from a file or Code view.
  file?: string;
  assistant?: import("./assistTypes").AssistantConfig;
  embed?: import("./assistTypes").EmbedConfig;
  // What the builder says back, all optional: what it built, the services it
  // still needs, and the parts of the request it cannot do.
  plan?: string[];
  needs?: { name: string; why: string }[];
  cannot?: string[];
  summary?: string;
  // Markdown answer when the turn also asked a question.
  answer?: string;
  // The builder's steps, when it built a project.
  work?: import("./agentBuild").AgentStep[];
};
export type AppSummary = {
  deleteAfter?: number | null;
  retentionDays?: number;
  id: string;
  title: string;
  createdAt: number;
  deadline: number;
  closedAt: number | null;
  version: number;
  release?: number;
  steps?: import("./liveTypes").StepDef[];
  aiLimit?: number;
  // The canonical `.untl.html` file when the draft came from a file or Code view.
  file?: string;
};
export type AppSummaryNote = {
  resultVersion?: number;
  text: string;
  receipt: Receipt;
  at: number;
  rows: number;
  totalRows: number;
  capped: boolean;
};
export type AppQuestionNote = {
  resultVersion?: number;
  question: string;
  answer: string;
  receipt: Receipt;
  at: number;
  rows: number;
  totalRows: number;
  capped: boolean;
};
export type AppRun = AppSummary &
  Snapshot & {
    // Plain share link only: the app's own address, where a person signs in to connect their own data.
    signInAt?: string;
    // Plain share link only: the app has a row rule, so a signed-out visitor sees no rows.
    rowsScoped?: boolean;
    // Plain share link of a seeded story app in a demo workspace only: the
    // sample people the link may sign in as, and who is signed in as demo.
    demoIdentity?: { people: string[] };
    demoSignedIn?: string;
    firstSave?: number;
    lastSave?: number;
    summary?: AppSummaryNote;
    questions?: AppQuestionNote[];
    reuse?: { selection: Selection[] };
    html: string;
    state: SharedState;
    token?: string;
    project?: string | null;
    view?: string;
    verification?: {
      revision: string;
      approvedAt: number;
      checks: { compared: boolean }[];
    };
    embedOrigin?: string;
    customDomain?: boolean;
    // The signed-in person, on the app's own subdomain only.
    user?: { id: string; email: string };
    // The signed-in member opening an app shared with the workspace (or its
    // owners), and the people who can open that app. Never sent to a public
    // link viewer or a guest.
    viewer?: { id: string; name: string; email: string; role: string };
    people?: { id: string; name: string; email: string; role: string }[];
    // Who the link opens for: "workspace" or "owner". Absent means anyone with the link.
    shareWith?: "workspace" | "owner";
    // Owner reads only: the app's own subdomain, when one is connected.
    site?: { host: string; plan: import("./CustomDomain").SitePlan };
    accessPlan?: import("./Assignments").AccessPlan;
    // Owner reads only. Guests get serverEnabled, never the source.
    server?: string;
    destinations?: {
      id: string;
      name: string;
      version: number;
      deliveries: { path: string[]; delivered: boolean }[];
    }[];
    serverEnabled?: boolean;
    // Public origin that serves /a/:token when the runtime is not this server.
    guestOrigin?: string;
    // The end condition last saved in Access (date, deal, goal or manual).
    end?: {
      kind: "date" | "deal" | "goal" | "manual";
      label?: string;
      deal?: string | null;
      updatedAt?: number;
    };
    // Rows kept in the app's own tables when it closed (owner read, local server).
    outcome?: {
      tables: { name: string; rows: Record<string, unknown>[]; count: number }[];
      tablesKept: number;
      records: number;
    };
    steps?: import("./liveTypes").StepDef[];
    aiLimit?: number;
    assistant?: import("./assistTypes").AssistantConfig;
    embed?: import("./assistTypes").EmbedConfig;
    voice?: boolean;
  };
export type ActionResult = {
  version: number;
  output: unknown;
  state: SharedState;
};
export type SlackStatus = {
  private?: boolean;
  available: boolean;
  linked: boolean;
};
export type SlackPairing = { code: string; expiresAt: number };
export type AgentDraftSummary = {
  id: string;
  title: string;
  createdAt: number;
  selection: Selection[];
  receipt?: Receipt;
};
export type JobPlan = {
  id: string;
  appId: string;
  title: string;
  scope: { fields: number; people: number };
  nextAt: number;
  intervalDays: number;
  remaining: number;
  createdAt: number;
  cancelledAt: number | null;
  status: "planned" | "ready" | "done" | "cancelled";
};
export type WorkspaceData = ContextData & {
  retentionDays?: number;
  apps: AppSummary[];
  plans?: JobPlan[];
  agentDrafts?: AgentDraftSummary[];
  guidance?: boolean;
  enabled: boolean;
  skills: { id: string; title: string; createdAt: number }[];
  runtime?: "aws" | "local";
  slack?: SlackStatus;
  voice?: boolean;
};
export type ProviderConfig = {
  provider:
    | "nexus"
    | "anthropic"
    | "openai"
    | "fireworks"
    | "gemini"
    | "openrouter"
    | "vercel";
  model: string;
  key: string;
};
