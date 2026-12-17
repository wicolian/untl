import type { StepDef } from "../liveTypes";

export type SkillSource = {
  title: string;
  html: string;
  server?: string;
  steps?: StepDef[];
  aiLimit?: number;
};

export const hasServer = (app: { server?: string }) => !!app.server?.trim();

export function skillFile(app: SkillSource) {
  return {
    format: "untl/skill-v1",
    title: app.title,
    html: app.html,
    ...(hasServer(app) ? { server: app.server } : {}),
    ...(app.steps?.length ? { steps: app.steps } : {}),
    ...(app.aiLimit ? { aiLimit: app.aiLimit } : {}),
  };
}

export function download(name: string, data: unknown) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  a.download = name + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Copy text. Browsers that need a fresh click refuse quietly; the caller then
// shows a Copy button that works on the next click.
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// Remembers, for one page load, which app was just published so its editor
// opens with the link ready.
const PUBLISHED = "untl-just-published";
export function markPublished(id: string, copied: boolean) {
  try {
    sessionStorage.setItem(PUBLISHED, JSON.stringify({ id, copied }));
  } catch {
    // Private windows can refuse storage; the panel then opens closed.
  }
}
export function takePublished(id: string): { copied: boolean } | null {
  try {
    const raw = sessionStorage.getItem(PUBLISHED);
    if (!raw) return null;
    const value = JSON.parse(raw) as { id?: string; copied?: boolean };
    if (value.id !== id) return null;
    sessionStorage.removeItem(PUBLISHED);
    return { copied: value.copied === true };
  } catch {
    return null;
  }
}
