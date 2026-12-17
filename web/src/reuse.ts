import type { AccessPlan } from "./Assignments";
import { resultTables } from "./projection";
import { plainFieldName, plainTableName } from "./readable";
import type { AppRun, Dataset, Selection } from "./v2types";

type SlotLike = {
  id?: string;
  label?: string;
  member?: string;
  rows?: string[];
  fields?: string[];
  deadline?: number;
  revoked?: boolean;
  version?: number;
  state?: Record<string, unknown>;
};

function firstFields(rows: Record<string, unknown>[]) {
  const fields: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!fields.includes(key)) fields.push(key);
    }
  }
  return fields;
}

export function liveSlots(app: Pick<AppRun, "state">): SlotLike[] {
  const value = (app.state as { assignments?: unknown } | undefined)
    ?.assignments;
  return Array.isArray(value) ? (value as SlotLike[]) : [];
}

// The current audience from the live assignment slots, with revoked people
// left out and reassigned members kept. Falls back to the launch snapshot for
// apps without live slots.
export function reusePlan(
  app: Pick<AppRun, "accessPlan" | "state">,
): AccessPlan | null {
  const base = app.accessPlan;
  if (!base) return null;
  const slots = liveSlots(app);
  if (!slots.length) return base;
  const active = slots.filter(
    (slot) =>
      !slot.revoked &&
      typeof slot.member === "string" &&
      slot.member.length > 0 &&
      Array.isArray(slot.rows) &&
      Array.isArray(slot.fields),
  );
  // Keep assignment mode on with no people when everyone was revoked, so the
  // owner chooses new people or turns assignment off on purpose.
  if (!active.length) return { sourceId: base.sourceId, assignments: [] };
  return {
    sourceId: base.sourceId,
    assignments: active.map((slot) => ({
      member: slot.member!,
      label: typeof slot.label === "string" ? slot.label : "",
      rows: slot.rows!,
      fields: slot.fields!,
      deadline: 0,
    })),
  };
}

// Rebuild the attached data selection from the stored launch selection, the
// snapshot saved with an app, or the fields in an access plan.
export function reuseSelection(
  app: Pick<AppRun, "data" | "accessPlan" | "reuse" | "state">,
  datasets: Dataset[],
): Selection[] {
  const selections: Selection[] = [];
  for (const stored of app.reuse?.selection ?? []) {
    const dataset = datasets.find((item) => item.id === stored.id);
    if (!dataset) continue;
    const fields = stored.fields.filter((field) =>
      dataset.fields.includes(field),
    );
    if (
      app.accessPlan &&
      dataset.key &&
      dataset.fields.includes(dataset.key) &&
      !fields.includes(dataset.key)
    ) {
      fields.push(dataset.key);
    }
    if (fields.length) selections.push({ id: dataset.id, fields });
  }
  if (selections.length) return selections;
  for (const [name, rows] of Object.entries(app.data ?? {})) {
    const dataset = datasets.find((item) => item.name === name);
    if (!dataset || !Array.isArray(rows) || !rows.length) continue;
    const fields = firstFields(rows as Record<string, unknown>[]).filter(
      (field) => dataset.fields.includes(field),
    );
    if (fields.length) selections.push({ id: dataset.id, fields });
  }
  if (selections.length || !app.accessPlan?.assignments?.length) {
    return selections;
  }
  // Older assigned apps keep their fields in the access plan only.
  const dataset = datasets.find((item) => item.id === app.accessPlan?.sourceId);
  if (!dataset) return selections;
  const fields: string[] = [];
  for (const assignment of app.accessPlan.assignments) {
    for (const field of assignment.fields) {
      if (dataset.fields.includes(field) && !fields.includes(field)) {
        fields.push(field);
      }
    }
  }
  if (
    dataset.key &&
    dataset.fields.includes(dataset.key) &&
    !fields.includes(dataset.key)
  ) {
    fields.push(dataset.key);
  }
  if (fields.length) selections.push({ id: dataset.id, fields });
  return selections;
}

// Data that changed in the workspace since the app was launched.
export function dataChanges(
  app: Pick<AppRun, "data" | "accessPlan" | "reuse">,
  datasets: Dataset[],
): string[] {
  const changes: string[] = [];
  const stored = app.reuse?.selection ?? [];
  if (stored.length) {
    let missingSources = 0;
    for (const selection of stored) {
      const dataset = datasets.find((item) => item.id === selection.id);
      if (!dataset) {
        missingSources++;
        continue;
      }
      const missing = selection.fields.filter(
        (field) => !dataset.fields.includes(field),
      );
      if (missing.length) {
        changes.push(`“${dataset.name}” no longer has: ${missing.join(", ")}.`);
      }
    }
    if (missingSources) {
      changes.push(
        missingSources === 1
          ? "An attached data source is no longer in this workspace."
          : `${missingSources} attached data sources are no longer in this workspace.`,
      );
    }
  }
  if (!stored.length) {
    for (const [name, rows] of Object.entries(app.data ?? {})) {
      const dataset = datasets.find((item) => item.name === name);
      if (!dataset) {
        changes.push(`Attached data “${name}” is no longer in this workspace.`);
        continue;
      }
      if (!Array.isArray(rows) || !rows.length) continue;
      const missing = firstFields(rows as Record<string, unknown>[]).filter(
        (field) => !dataset.fields.includes(field),
      );
      if (missing.length) {
        changes.push(`“${name}” no longer has: ${missing.join(", ")}.`);
      }
    }
  }
  const plan = app.accessPlan;
  if (plan?.assignments?.length) {
    const dataset = datasets.find((item) => item.id === plan.sourceId);
    if (!dataset) {
      if (!stored.length) {
        changes.push(
          "The assigned data source is no longer in this workspace.",
        );
      }
    } else {
      const missing = new Set<string>();
      for (const assignment of plan.assignments) {
        for (const field of assignment.fields) {
          if (!dataset.fields.includes(field)) missing.add(field);
        }
      }
      if (missing.size) {
        changes.push(
          `The assigned data source no longer has: ${[...missing].join(", ")}.`,
        );
      }
      if (dataset.key) {
        const present = new Set(
          dataset.rows
            .map((row) => row[dataset.key])
            .filter(
              (value) =>
                value !== null &&
                value !== undefined &&
                String(value).trim() !== "",
            )
            .map((value) => String(value)),
        );
        const missingRows = new Set<string>();
        for (const assignment of plan.assignments) {
          for (const row of assignment.rows) {
            if (!present.has(String(row))) missingRows.add(row);
          }
        }
        if (missingRows.size) {
          changes.push(
            `Assigned rows are missing from “${dataset.name}”: ${[...missingRows].join(", ")}.`,
          );
        }
      }
    }
  }
  return changes;
}

function blank(value: unknown) {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "")
  );
}

export type LastRunRecap = {
  changed: string[];
  unfinished: string[];
};

export function lastRunRecap(app: AppRun): LastRunRecap {
  const changed: string[] = [];
  const unfinished: string[] = [];
  const slots = liveSlots(app);
  const assigned =
    slots.length > 0 || (app.accessPlan?.assignments ?? []).length > 0;
  if (!assigned) {
    if (app.version > 0) {
      changed.push(
        `${app.version} ${app.version === 1 ? "save was" : "saves were"} made.`,
      );
    } else {
      unfinished.push("No changes were saved.");
    }
  }
  if (app.summary) changed.push("A Nexus summary was saved.");
  if (app.questions?.length) {
    changed.push(
      `${app.questions.length} ${
        app.questions.length === 1 ? "answer was" : "answers were"
      } saved.`,
    );
  }
  if (app.verification?.checks?.length) {
    const checks = app.verification.checks.length;
    changed.push(
      `${checks} ${checks === 1 ? "view was" : "views were"} reviewed before launch.`,
    );
  }
  if (app.closedAt && app.closedAt < app.deadline - 60_000) {
    changed.push("Closed before its end time.");
  }
  if (assigned) {
    slots.forEach((slot, index) => {
      const name = slot.label || "Person " + (index + 1);
      if (slot.revoked) {
        changed.push(`${name}: access was revoked.`);
        return;
      }
      const state =
        slot.state &&
        typeof slot.state === "object" &&
        !Array.isArray(slot.state)
          ? slot.state
          : {};
      if (Object.keys(state).length > 0) {
        changed.push(`${name} saved results.`);
      } else {
        unfinished.push(`${name} made no saved changes.`);
      }
    });
  } else {
    const tables = resultTables(app.state);
    if (!tables.length && app.version > 0) {
      unfinished.push("No result tables were found in the saved state.");
    }
    const rawNames = tables.map((table) => table.name);
    for (const table of tables) {
      const tableLabel = /[._A-Z-]/.test(table.name)
        ? plainTableName(table.name, rawNames)
        : table.name;
      for (const field of table.rows.length ? Object.keys(table.rows[0]) : []) {
        const count = table.rows.filter((row) => blank(row[field])).length;
        if (count > 0) {
          const fieldLabel = /[A-Z_]|Id$/.test(field)
            ? plainFieldName(field)
            : field;
          unfinished.push(
            `${tableLabel}: ${fieldLabel} is empty in ${count} of ${table.rows.length} ${
              table.rows.length === 1 ? "row" : "rows"
            }.`,
          );
        }
      }
    }
  }
  if (!app.summary && !assigned) {
    unfinished.push("No saved summary yet.");
  } else if (app.summary?.capped) {
    const left = Math.max(0, app.summary.totalRows - app.summary.rows);
    unfinished.push(
      `The saved summary used ${app.summary.rows} of ${app.summary.totalRows} rows; ${left} ${
        left === 1 ? "row was" : "rows were"
      } left out.`,
    );
  }
  for (const item of app.questions ?? []) {
    if (item.capped) {
      const left = Math.max(0, item.totalRows - item.rows);
      unfinished.push(
        `The answer to “${item.question}” used ${item.rows} of ${item.totalRows} rows; ${left} ${
          left === 1 ? "row was" : "rows were"
        } left out.`,
      );
    }
  }
  return { changed, unfinished };
}

export type ReuseSummary = {
  kept: string[];
  check: string[];
};

// What the second run keeps from the last one, and what the owner still has
// to decide. Guest links and access grants are never kept.
export function reuseSummary(
  app: Pick<
    AppRun,
    | "html"
    | "server"
    | "data"
    | "accessPlan"
    | "reuse"
    | "state"
    | "embedOrigin"
    | "customDomain"
    | "deadline"
    | "createdAt"
  >,
  datasets: Dataset[],
): ReuseSummary {
  const kept: string[] = [];
  const check: string[] = [];
  if (app.html) {
    kept.push("Title and app code");
  }
  if (app.server?.trim()) kept.push("Server action");
  const selection = reuseSelection(app, datasets);
  for (const item of selection) {
    const dataset = datasets.find((d) => d.id === item.id);
    if (dataset) kept.push(`Fields for ${dataset.name}`);
  }
  const plan = reusePlan(app);
  if (plan) {
    if (plan.assignments.length) {
      for (const assignment of plan.assignments) {
        kept.push(
          `Access for ${assignment.label || assignment.member.slice(0, 8)}`,
        );
      }
    } else {
      check.push("Choose who still has access.");
    }
  } else if (selection.length) {
    check.push("Choose who can open the app.");
  }
  if (app.embedOrigin) {
    kept.push(app.customDomain ? "Custom domain" : "Embed site");
  }
  if (app.deadline > app.createdAt) kept.push("End time length");
  check.push("Check the end time.");
  for (const change of dataChanges(app, datasets)) check.push(change);
  return { kept, check };
}
