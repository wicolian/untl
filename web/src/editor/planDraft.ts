import type { Selection } from "../v2types";
import { parsePlan, planProblems, type Plan } from "./plan";

type Draft = { plan: Plan; selection: Selection[] };

// A plan precedes the first project version. Give this history entry its
// own id until the builder assigns the project one. No request text or rows.
function key(owner: string, project: string | undefined, create: boolean) {
  let id = project || history.state?.untlPlan;
  if (!id && create) {
    id = crypto.randomUUID();
    history.replaceState({ ...history.state, untlPlan: id }, "");
  }
  return id ? "untl-plan:" + JSON.stringify([owner, id]) : null;
}

export function restorePlan(owner: string, project?: string): Draft | null {
  try {
    const name = key(owner, project, false);
    if (!name) return null;
    const saved = JSON.parse(sessionStorage.getItem(name) || "null");
    if (!saved || !Array.isArray(saved.selection)) return null;
    const plan = parsePlan(saved.plan);
    // Incomplete edits are valid drafts. Malformed structures are not.
    planProblems(plan, []);
    if (!saved.selection.every((s: Selection) =>
      typeof s.id === "string" && Array.isArray(s.fields) &&
      s.fields.every((field) => typeof field === "string"))) return null;
    return { plan, selection: saved.selection };
  } catch {
    return null;
  }
}

export function savePlan(owner: string, project: string | undefined, draft: Draft | null) {
  try {
    const name = key(owner, project, !!draft);
    if (!name) return true;
    if (draft) sessionStorage.setItem(name, JSON.stringify(draft));
    else sessionStorage.removeItem(name);
    return true;
  } catch {
    return false;
  }
}
