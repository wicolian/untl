import { parseAppFile } from "./appFile";
export type StepOutputType = "text" | "long" | "number" | "yesno" | string[];

export type StepDef = {
  name: string;
  label: string;
  kind: "record" | "all";
  auto: boolean;
  instruction: string;
  input: string[];
  output: Record<string, StepOutputType>;
  /** Read tools the server runs just before the model call. */
  use?: { tool: string; with: Record<string, string> }[];
};

export type RecordAi = {
  status: "running" | "done" | "failed";
  output?: Record<string, unknown>;
  error?: string;
  model?: string;
  tokens?: number;
  ms?: number;
  forV?: string | number;
  /** The commit a tool step read; an action posts only for it. */
  head?: string;
};

export type LiveRecord = {
  id: string;
  at: number;
  updated?: number;
  v: number;
  fields: Record<string, unknown>;
  ai?: Record<string, RecordAi>;
  /** Results of write actions, by action name. */
  done?: Record<string, { status: "running" | "done" | "failed"; at?: number; url?: string; error?: string }>;
};

export type RecordsAi = { used: number; limit: number; available: boolean };

export type StepReport = {
  output: Record<string, unknown>;
  at: number;
  count: number;
};

export type RecordsPage = { rev: number; records: LiveRecord[] };

export type RecordsReply = {
  rev: number;
  count: number;
  limit: number;
  more: boolean;
  pages: Record<string, RecordsPage>;
  steps?: StepDef[];
  ai?: { used?: number; limit?: number; available?: boolean };
  reports?: Record<string, StepReport>;
  connections?: Record<string, { status: string; label: string }>;
};

export const MAX_RECORD_FIELDS = 40;

// Ready-made AI apps carry their step list in a JSON script tag inside the HTML,
// so the parent can read it for the preview, the launch panel and guest pages.
const STEPS_TAG = /<script[^>]*id=["']untl-steps["'][^>]*>([\s\S]*?)<\/script>/i;

export function cleanSteps(value: unknown): StepDef[] {
  if (!Array.isArray(value)) return [];
  const out: StepDef[] = [];
  for (const step of value) {
    if (!step || typeof step !== "object") continue;
    const item = step as Record<string, unknown>;
    if (
      typeof item.name !== "string" ||
      typeof item.label !== "string" ||
      (item.kind !== "record" && item.kind !== "all") ||
      !Array.isArray(item.input) ||
      !item.input.every((name) => typeof name === "string") ||
      !item.output ||
      typeof item.output !== "object" ||
      Array.isArray(item.output)
    ) {
      continue;
    }
    const output: Record<string, StepOutputType> = {};
    let ok = true;
    for (const [key, type] of Object.entries(
      item.output as Record<string, unknown>,
    )) {
      if (
        type === "text" ||
        type === "long" ||
        type === "number" ||
        type === "yesno" ||
        (Array.isArray(type) && type.every((v) => typeof v === "string"))
      ) {
        output[key] = type as StepOutputType;
      } else {
        ok = false;
        break;
      }
    }
    if (!ok || Object.keys(output).length === 0) continue;
    out.push({
      name: item.name,
      label: item.label,
      kind: item.kind,
      auto: item.auto === true,
      instruction: typeof item.instruction === "string" ? item.instruction : "",
      input: item.input as string[],
      output,
      ...(Array.isArray(item.use) && item.use.length
        ? { use: item.use as StepDef["use"] }
        : {}),
    });
  }
  return out;
}

export function extractSteps(html: string): StepDef[] {
  if (html && html.includes('id="untl-app"')) {
    try {
      const steps = parseAppFile(html).steps;
      if (Array.isArray(steps) && steps.length) return cleanSteps(steps);
    } catch {
      // Fall through to the legacy steps tag.
    }
  }
  if (!html || html.indexOf("untl-steps") < 0) return [];
  const match = html.match(STEPS_TAG);
  if (!match) return [];
  try {
    return cleanSteps(JSON.parse(match[1]));
  } catch {
    return [];
  }
}

// True when the app keeps live records, with or without AI steps.
export const usesRecords = (html = "", steps: unknown[] = []) =>
  steps.length > 0 || html.includes("untl.records");

export function outputLabel(type: StepOutputType): string {
  if (type === "text") return "text";
  if (type === "long") return "long text";
  if (type === "number") return "number";
  if (type === "yesno") return "yes or no";
  return "one of: " + type.join(", ");
}
