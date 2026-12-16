export type Provider =
  "genie" | "sheets" | "snowflake" | "csv" | "json" | "result";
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
};
export type Edge = {
  id: string;
  fromId: string;
  fromField: string;
  toId: string;
  toField: string;
  label: string;
};
export type ContextData = { datasets: Dataset[]; edges: Edge[] };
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
export type Sketch = {
  title: string;
  html: string;
  model: string;
  tokens: number;
  // Optional server action: source that defines handle(input, state, data, links).
  server?: string;
};
export type AppSummary = {
  id: string;
  title: string;
  createdAt: number;
  deadline: number;
  closedAt: number | null;
  version: number;
};
export type AppRun = AppSummary &
  Snapshot & {
    html: string;
    state: SharedState;
    token?: string;
    // Owner reads only. Guests get serverEnabled, never the source.
    server?: string;
    serverEnabled?: boolean;
    // Public origin that serves /a/:token when the runtime is not this server.
    guestOrigin?: string;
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
export type WorkspaceData = ContextData & {
  apps: AppSummary[];
  enabled: boolean;
  skills: { id: string; title: string; createdAt: number }[];
  runtime?: "aws" | "local";
  slack?: SlackStatus;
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
