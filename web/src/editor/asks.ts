// Inline asks: what the build chat needs from the person before it can go on.
// Each ask is an assistant-ui tool call with no result. The card in the chat
// adds the result (human in the loop), and Studio carries the build on.

export type AskTool = "ask_data" | "ask_key" | "ask_access" | "ask_publish" | "ask_retry" | "ask_intent" | "ask_api";

export type DataSource = { id: string; name: string; via: "oauth" | "database" | "csv" };
export type DataList = { id: string; name: string; fields: string[]; rows: number };
export type DataAskArgs = {
  kind?: "data";
  subject: string;
  title: string;
  why: string;
  sources: DataSource[];
  lists: DataList[];
};
export type DataAnswer =
  | {
      kind: "data";
      via: "sample" | "list" | "csv" | "database" | "oauth";
      name: string;
      datasetId?: string;
      fields?: string[];
    }
  | { kind: "data"; via: "skip" };

export type ApiAskArgs = {
  kind?: "api";
  title: string;
  why: string;
  url?: string;
  path?: string;
  method?: string;
};
export type ApiAnswer =
  | {
      kind: "api";
      via: "http";
      name: string;
      endpoint: string;
      method: string;
      path: string;
      params: string[];
    }
  | { kind: "api"; cancel: true };

export type KeyProvider = { id: string; name: string; example?: string };
export type KeyAskArgs = {
  reason: string;
  provider: string;
  model: string;
  providers: KeyProvider[];
  // Nexus Auto runs here, so the person can switch instead of adding a key.
  nexus: boolean;
};
export type KeyAnswer =
  | { kind: "key"; provider: string; model: string; key: string }
  | { kind: "key"; nexus: true }
  | { kind: "key"; cancel: true };

export type Who = "link" | "domain" | "people" | "deal";
export type Match = "email" | "domain" | "company" | "list";
export type RowRule = { kind: "all" } | { kind: "match"; field: string; by: Match } | null;
export type AccessAskArgs = {
  title: string;
  // Text fields of the app's tables, the fields a row rule may match on.
  fields: string[];
  // Attached rows, for the View-as check before anything is published.
  rows: Record<string, unknown>[];
  until: number;
  // Sign-in by email can be set here (hosted Untl with a subdomain).
  signIn: boolean;
  // The starter's default row rule, when its config names one.
  defaultRule?: { field: string; by: Match };
};
export type AccessAnswer =
  | {
      kind: "access";
      who: Who;
      domain?: string;
      emails?: string[];
      deal?: { id: string; name: string };
      rule: RowRule;
      // The app has tables with rows a rule can scope.
      rows: boolean;
      until: { kind: "date"; at: number } | { kind: "deal"; at: number };
    }
  | { kind: "access"; cancel: true };

export type PublishAskArgs = { title: string; lines: string[] };
export type PublishAnswer = { kind: "publish"; confirmed: boolean };

export type RetryAskArgs = { reason: string; request: string; repair?: boolean };
export type RetryAnswer = { kind: "retry"; again: boolean };

// The intent step's one short question when something essential is missing.
export type IntentAskArgs = { question: string; who?: string; job?: string };
export type IntentAnswer = { kind: "intent"; answer: string } | { kind: "intent"; skip: true };

export type AskAnswer = DataAnswer | ApiAnswer | KeyAnswer | AccessAnswer | PublishAnswer | RetryAnswer | IntentAnswer;

export type Ask =
  | { id: string; at: number; request?: string; tool: "ask_data"; args: DataAskArgs; result?: DataAnswer }
  | { id: string; at: number; request?: string; tool: "ask_api"; args: ApiAskArgs; result?: ApiAnswer }
  | { id: string; at: number; request?: string; tool: "ask_key"; args: KeyAskArgs; result?: KeyAnswer }
  | { id: string; at: number; request?: string; tool: "ask_access"; args: AccessAskArgs; result?: AccessAnswer }
  | { id: string; at: number; request?: string; tool: "ask_publish"; args: PublishAskArgs; result?: PublishAnswer }
  | { id: string; at: number; request?: string; tool: "ask_retry"; args: RetryAskArgs; result?: RetryAnswer }
  | { id: string; at: number; request?: string; tool: "ask_intent"; args: IntentAskArgs; result?: IntentAnswer };

export function addAsk(list: Ask[], ask: Ask): Ask[] {
  // Keep the tool call the person is already answering, including its replay ID.
  if (
    ask.tool === "ask_data" &&
    ask.request &&
    list.some((a) => a.tool === ask.tool && !a.result && a.request === ask.request)
  ) return list;
  const kept = list.filter((a) => a.result || a.tool !== ask.tool);
  const shown = !!ask.request && kept.some((a) => a.request === ask.request);
  return [...kept, shown ? { ...ask, request: undefined } : ask];
}

let seq = 0;
export const askId = () => `ask-${Date.now().toString(36)}-${(seq++).toString(36)}`;

// A failure in words a person uses: what broke, then what to do.
export function plainReason(message: string, status = 0): string {
  const text = (message || "").replace(/\s+/g, " ").trim();
  if (!text || /^\s*[[{<]/.test(text))
    return "The build stopped without a reason. Try again; your request is kept.";
  if (/failed to fetch|networkerror|load failed|connection lost/i.test(text) || status === 0 && /network/i.test(text))
    return "Untl could not reach the server. Check your connection, then try again.";
  if (/sandbox/i.test(text))
    return "The build machine is not ready on this server, so the app could not be built. Try again in a moment.";
  if (/timed? ?out|took too long|deadline/i.test(text))
    return "The model took too long to answer. Try again, or ask for a smaller change.";
  if (/401|unauthori[sz]ed|invalid api key|incorrect api key|api key/i.test(text))
    return "The model refused the key. Check the key, or switch to Nexus Auto.";
  if (/rate limit|429|too many requests/i.test(text))
    return "The model is busy right now. Wait a minute, then try again.";
  if (/disabled on this server/i.test(text))
    return "AI building is turned off on this server. Use a model key or a starter instead.";
  return text.length > 220 ? text.slice(0, 217).trimEnd() + "…" : text;
}

const MATCH_WORDS: Record<Match, string> = {
  email: "their email",
  domain: "their email domain",
  company: "their company from the CRM contact",
  list: "a list you assign",
};

// With no rule, a link visitor sees every row and a signed-in person sees
// none (the server's rule, src/rows.rs).
export function ruleLine(rule: RowRule, who: Who = "link"): string {
  if (!rule)
    return who === "link"
      ? "Everyone with the link sees all rows."
      : "Signed-in people see no rows until you set a rule.";
  if (rule.kind === "all") return "Everyone sees all rows.";
  const line = `Each signed-in person sees rows where ${rule.field} matches ${MATCH_WORDS[rule.by]}.`;
  return who === "link" ? `${line} People with only the link see no rows.` : line;
}

export function whoLine(a: Extract<AccessAnswer, { who: Who }>): string {
  if (a.who === "domain") return `People at ${a.domain} sign in with their work email.`;
  if (a.who === "people") {
    const n = a.emails?.length ?? 0;
    return `${n === 1 ? "1 named person signs" : `${n} named people sign`} in with their email.`;
  }
  if (a.who === "deal") return `Contacts on the ${a.deal?.name ?? "chosen"} deal sign in.`;
  return "Anyone with the link can open it.";
}

export function untilLine(a: Extract<AccessAnswer, { who: Who }>, now = Date.now()): string {
  const date = new Date(a.until.at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const days = Math.max(0, Math.round((a.until.at - now) / 86400000));
  const left = days === 0 ? "today" : days === 1 ? "in 1 day" : `in ${days} days`;
  return a.until.kind === "deal"
    ? `Ends when the deal closes, won or lost, and on ${date} at the latest.`
    : `Ends on ${date}, ${left}.`;
}

const domainOf = (email: string) => email.split("@")[1]?.toLowerCase() ?? "";

// The rows one person would see under a rule, read from the attached data.
// Null when the rule cannot be checked on these rows.
export function viewAs(
  rows: Record<string, unknown>[],
  rule: RowRule,
  email: string,
): Record<string, unknown>[] | null {
  const who = email.trim().toLowerCase();
  if (!rule) return [];
  if (rule.kind === "all") return rows;
  if (!rows.length || !(rule.field in rows[0])) return null;
  if (rule.by === "company" || rule.by === "list") return null;
  return rows.filter((row) => {
    const value = String(row[rule.field] ?? "").trim().toLowerCase();
    if (!value) return false;
    if (rule.by === "email") return value === who;
    const domain = domainOf(who);
    return !!domain && (value === domain || domainOf(value) === domain);
  });
}

export const emailList = (text: string) => [
  ...new Set(
    text
      .split(/[\s,;]+/)
      .map((s) => s.trim().toLowerCase())
      .filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)),
  ),
];

const MAX_ROWS = 500;
const MAX_FIELDS = 40;

// A small CSV reader: quoted cells, commas and new lines inside quotes,
// numbers as numbers. Throws with a sentence a person can act on.
export function readCsv(raw: string): { fields: string[]; rows: Record<string, string | number | null>[] } {
  const table: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const text = raw.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      table.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    table.push(row);
  }
  const lines = table.filter((r) => r.some((v) => v.trim()));
  if (lines.length < 2) throw new Error("This file has no data rows. Use a CSV with a header row and at least one row.");
  const used = new Map<string, number>();
  const fields = lines[0].map((h, i) => {
    const base =
      h
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .replace(/^(\d)/, "c_$1") || `column_${i + 1}`;
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    return n ? `${base}_${n + 1}` : base;
  });
  if (fields.length > MAX_FIELDS) throw new Error(`This file has ${fields.length} columns. Untl keeps at most ${MAX_FIELDS}.`);
  const body = lines.slice(1);
  if (body.length > MAX_ROWS) throw new Error(`This file has ${body.length} rows. Untl keeps at most ${MAX_ROWS}. Filter it, then try again.`);
  const rows = body.map((cells) =>
    Object.fromEntries(
      fields.map((f, i) => {
        const v = (cells[i] ?? "").trim();
        if (!v) return [f, null];
        return [f, /^-?\d+(\.\d+)?$/.test(v) && v.length < 16 ? Number(v) : v];
      }),
    ),
  );
  return { fields, rows };
}

// A list name from a file name: lower case words joined by underscores.
export function listName(file: string): string {
  return (
    file
      .replace(/\.[a-z0-9]+$/i, "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/^(\d)/, "list_$1")
      .slice(0, 48) || "uploaded_data"
  );
}
