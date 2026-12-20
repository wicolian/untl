// The plan a person edits and approves in Plan mode. The server checks the
// same shape (src/builder/plan.rs); these helpers keep the panel honest while
// editing and name every problem in words a person reads.

import { demoEnd } from "../api";

export type PlanWho = "anyone" | "team" | "owner";
export type PlanRead = { object: string; fields: string[] };
export type PlanScreen = { name: string; shows: string; reads: PlanRead[] };
export type PlanTable = { name: string; columns: string[] };
export type PlanAction = {
  screen?: number;
  label: string;
  who: PlanWho;
  writes: string[];
  does: string;
};
export type PlanEnd = { kind: "date" | "stage"; value: string };
export type Plan = {
  purpose: string;
  who: string;
  starter: string | null;
  screens: PlanScreen[];
  tables: PlanTable[];
  actions: PlanAction[];
  rowRule: string;
  end: PlanEnd;
};

// A map object the plan may read, with the fields it really has.
export type PlanObject = { name: string; fields: string[] };

export const WHO_LABELS: Record<PlanWho, string> = {
  anyone: "Anyone with the link",
  team: "Owner and team",
  owner: "Owner only",
};

const identifier = (name: string) =>
  /^[a-z][a-z0-9_]*$/.test(name) && name.length <= 40 && name !== "id";

// Plans use UTC calendar dates on both the editor and server.
export const earliestEnd = () => new Date(demoEnd() ?? Date.now() + 86400000).toISOString().slice(0, 10);

const isDate = (value: string) => {
  if (demoEnd() && value !== earliestEnd()) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < earliestEnd()) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

// What stops this plan from being approved, in plain sentences. Empty means ready.
export function planProblems(plan: Plan, objects: PlanObject[]): string[] {
  const problems: string[] = [];
  if (!plan.purpose.trim()) problems.push("Add a purpose.");
  if (!plan.who.trim()) problems.push("Say who uses the app.");
  if (!plan.rowRule.trim()) problems.push("Add the row rule.");
  if (plan.screens.length === 0) problems.push("Keep at least one screen.");
  for (const screen of plan.screens) {
    if (!screen.name.trim()) problems.push("Every screen needs a name.");
    if (!screen.shows.trim()) problems.push("Describe what each screen shows.");
    for (const read of screen.reads) {
      const source = objects.find((o) => o.name === read.object);
      if (!source) {
        problems.push(`${read.object} is not in your map.`);
        continue;
      }
      for (const field of read.fields) {
        if (!source.fields.includes(field)) {
          problems.push(`${read.object} has no field ${field}.`);
        }
      }
    }
  }
  const names = new Set<string>();
  for (const table of plan.tables) {
    if (!identifier(table.name)) {
      problems.push(`Table ${table.name || "(empty)"} needs a name of lowercase letters, digits or _.`);
    } else if (names.has(table.name)) {
      problems.push(`Table ${table.name} is listed twice.`);
    }
    names.add(table.name);
    if (table.columns.length === 0) {
      problems.push(`Table ${table.name || "(empty)"} needs at least one column.`);
    }
    for (const column of table.columns) {
      if (!identifier(column)) {
        problems.push(`Column ${column || "(empty)"} needs a name of lowercase letters, digits or _.`);
      }
    }
  }
  for (const action of plan.actions) {
    if (!plan.screens[action.screen ?? 0]) problems.push("Choose a screen for each action.");
    if (!action.label.trim()) problems.push("Every action needs a label.");
    if (action.writes.length === 0) {
      problems.push(`${action.label || "An action"} needs a table to write.`);
    }
    for (const table of action.writes) {
      if (!names.has(table)) {
        problems.push(`${action.label || "An action"} writes ${table}, which is not a table.`);
      }
    }
  }
  if (plan.end.kind === "date" && !isDate(plan.end.value.trim())) {
    problems.push(demoEnd() ? "Choose the day this demo expires." : "Choose an end date after today.");
  }
  if (plan.end.kind === "stage" && !plan.end.value.trim()) {
    problems.push("Name the stage that ends the app.");
  }
  return [...new Set(problems)];
}

// Short line for the diagram and the chat: when the app stops.
export function endLine(end: PlanEnd): string {
  if (end.kind === "date") {
    const expiry = demoEnd();
    if (expiry && end.value === earliestEnd()) {
      return "Ends with the demo on " + new Date(expiry).toLocaleString(undefined, {
        month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
      });
    }
    const date = new Date(end.value + "T00:00:00");
    if (Number.isNaN(date.getTime())) return "Ends on " + end.value;
    return (
      "Ends " +
      date.toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    );
  }
  return "Ends: " + end.value;
}

// A fresh column or table name that is not taken yet.
export function freeName(base: string, taken: string[]): string {
  const clean = base.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "item";
  if (!taken.includes(clean) && clean !== "id") return clean;
  for (let i = 2; ; i++) {
    const next = `${clean}_${i}`;
    if (!taken.includes(next)) return next;
  }
}

// Rename a table and keep every action that writes it pointing at the new name.
export function renameTable(plan: Plan, from: string, to: string): Plan {
  return {
    ...plan,
    tables: plan.tables.map((t) => (t.name === from ? { ...t, name: to } : t)),
    actions: plan.actions.map((a) => ({
      ...a,
      writes: a.writes.map((w) => (w === from ? to : w)),
    })),
  };
}

// Remove a table and drop it from the actions that wrote it.
export function removeTable(plan: Plan, name: string): Plan {
  return {
    ...plan,
    tables: plan.tables.filter((t) => t.name !== name),
    actions: plan.actions.map((a) => ({
      ...a,
      writes: a.writes.filter((w) => w !== name),
    })),
  };
}

// Parse a plan reply from the server. Refuses anything of the wrong shape.
export function parsePlan(value: unknown): Plan {
  const plan = value as Plan;
  if (
    !plan ||
    typeof plan !== "object" ||
    typeof plan.purpose !== "string" ||
    typeof plan.who !== "string" ||
    typeof plan.rowRule !== "string" ||
    !Array.isArray(plan.screens) ||
    !Array.isArray(plan.tables) ||
    !Array.isArray(plan.actions) ||
    !plan.end ||
    typeof plan.end !== "object"
  ) {
    throw new Error("The plan came back in a shape this page cannot read.");
  }
  return plan;
}
