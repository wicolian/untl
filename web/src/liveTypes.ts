export type StepOutputType = "text" | "number" | "yesno" | string[];

export type StepDef = {
  name: string;
  label: string;
  kind: "record" | "all";
  auto: boolean;
  instruction: string;
  input: string[];
  output: Record<string, StepOutputType>;
};

export type RecordAi = {
  status: "running" | "done" | "failed";
  output?: Record<string, unknown>;
  error?: string;
  model?: string;
  tokens?: number;
  ms?: number;
  forV?: string | number;
};

export type LiveRecord = {
  id: string;
  at: number;
  updated?: number;
  v: number;
  fields: Record<string, unknown>;
  ai?: Record<string, RecordAi>;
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
};

export const MAX_RECORD_FIELDS = 40;

// Ready-made AI apps carry their step list in a JSON script tag inside the HTML,
// so the parent can read it for the preview, the launch panel and guest pages.
const STEPS_TAG = /<script[^>]*id=["']untl-steps["'][^>]*>([\s\S]*?)<\/script>/i;

export function extractSteps(html: string): StepDef[] {
  if (!html || html.indexOf("untl-steps") < 0) return [];
  const match = html.match(STEPS_TAG);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[1]);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (step): step is StepDef =>
        !!step &&
        typeof step === "object" &&
        typeof step.name === "string" &&
        typeof step.label === "string" &&
        (step.kind === "record" || step.kind === "all"),
    );
  } catch {
    return [];
  }
}

export function outputLabel(type: StepOutputType): string {
  if (type === "text") return "text";
  if (type === "number") return "number";
  if (type === "yesno") return "yes or no";
  return "one of: " + type.join(", ");
}
