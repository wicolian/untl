import assert from "node:assert/strict";
import test from "node:test";
import {
  dataChanges,
  lastRunRecap,
  reusePlan,
  reuseSelection,
  reuseSummary,
} from "../src/reuse";
import type { AppRun, Dataset } from "../src/v2types";

const datasets: Dataset[] = [
  {
    id: "d1",
    name: "votes",
    provider: "csv",
    description: "",
    fields: ["name", "choice", "note"],
    rows: [
      { name: "Ari", choice: "Tacos", note: "" },
      { name: "Bea", choice: "Salad", note: "ok" },
    ],
    key: "name",
    createdAt: 1,
    origin: "",
  },
];

const receipt = {
  source: "nexus" as const,
  provider: "nexus",
  kind: "summary",
  requested: "auto",
  model: "auto",
  promptTokens: 1,
  completionTokens: 1,
  tokens: 2,
  ms: 10,
  ultrafast: false,
  at: 1,
};

function app(overrides: Partial<AppRun> = {}): AppRun {
  return {
    id: "a1",
    title: "Team lunch poll",
    createdAt: 1,
    deadline: 1000,
    closedAt: 1000,
    version: 2,
    html: "<!doctype html><html></html>",
    state: {
      votes: [
        { name: "Ari", choice: "Tacos", note: "" },
        { name: "Bea", choice: "Salad", note: "ok" },
      ],
    },
    data: {
      votes: [
        { name: "Ari", choice: "Tacos", note: "" },
        { name: "Bea", choice: "Salad", note: "ok" },
      ],
    },
    links: [],
    ...overrides,
  };
}

test("reuse selection rebuilds dataset ids and fields from saved data", () => {
  assert.deepEqual(reuseSelection(app(), datasets), [
    { id: "d1", fields: ["name", "choice", "note"] },
  ]);
  assert.deepEqual(
    reuseSelection({ data: { missing: [{ a: 1 }] } }, datasets),
    [],
  );
  const narrowed = {
    ...datasets[0],
    fields: ["name", "choice"],
  };
  assert.deepEqual(reuseSelection(app(), [narrowed]), [
    { id: "d1", fields: ["name", "choice"] },
  ]);
  // Assigned apps keep their fields in the access plan.
  assert.deepEqual(
    reuseSelection(
      {
        data: {},
        accessPlan: {
          sourceId: "d1",
          assignments: [
            {
              member: "a".repeat(64),
              label: "Priya",
              rows: ["Ari"],
              fields: ["choice", "gone"],
              deadline: 1,
            },
            {
              member: "b".repeat(64),
              label: "Alex",
              rows: ["Bea"],
              fields: ["note"],
              deadline: 1,
            },
          ],
        },
      },
      datasets,
    ),
    [{ id: "d1", fields: ["choice", "note", "name"] }],
  );
  // A stored launch selection restores linked datasets and keeps the key.
  const linked: Dataset = {
    ...datasets[0],
    id: "d2",
    name: "teams",
    fields: ["team", "lead"],
    rows: [{ team: "A", lead: "Ari" }],
    key: "team",
  };
  assert.deepEqual(
    reuseSelection(
      {
        data: {},
        accessPlan: {
          sourceId: "d1",
          assignments: [
            {
              member: "a".repeat(64),
              label: "Priya",
              rows: ["Ari"],
              fields: ["choice"],
              deadline: 1,
            },
          ],
        },
        reuse: {
          selection: [
            { id: "d1", fields: ["name", "choice"] },
            { id: "d2", fields: ["team", "lead"] },
          ],
        },
      },
      [...datasets, linked],
    ),
    [
      { id: "d1", fields: ["name", "choice"] },
      { id: "d2", fields: ["team", "lead"] },
    ],
  );
  assert.deepEqual(
    dataChanges(
      {
        data: {},
        accessPlan: {
          sourceId: "d1",
          assignments: [
            {
              member: "a".repeat(64),
              label: "Priya",
              rows: ["Ari"],
              fields: ["gone"],
              deadline: 1,
            },
          ],
        },
      },
      datasets,
    ),
    ["The assigned data source no longer has: gone."],
  );
  assert.deepEqual(
    dataChanges(
      {
        data: {},
        accessPlan: {
          sourceId: "d1",
          assignments: [
            {
              member: "a".repeat(64),
              label: "Priya",
              rows: ["Ari", "Gone"],
              fields: ["choice"],
              deadline: 1,
            },
          ],
        },
      },
      datasets,
    ),
    ["Assigned rows are missing from “votes”: Gone."],
  );
});

test("reuse plan follows live slots and leaves out revoked people", () => {
  const base = {
    sourceId: "d1",
    assignments: [
      {
        member: "a".repeat(64),
        label: "Priya",
        rows: ["Ari"],
        fields: ["choice"],
        deadline: 5,
      },
      {
        member: "b".repeat(64),
        label: "Alex",
        rows: ["Bea"],
        fields: ["choice"],
        deadline: 5,
      },
    ],
  };
  // Without live slots the launch snapshot is kept.
  assert.deepEqual(reusePlan({ accessPlan: base, state: {} }), base);
  // Live slots reflect a revoke and a reassignment.
  const plan = reusePlan({
    accessPlan: base,
    state: {
      assignments: [
        {
          id: "s1",
          label: "Priya",
          member: "a".repeat(64),
          rows: ["Ari"],
          fields: ["choice"],
          deadline: 5,
          revoked: true,
          state: {},
        },
        {
          id: "s2",
          label: "Alex",
          member: "c".repeat(64),
          rows: ["Bea"],
          fields: ["choice"],
          deadline: 9,
          revoked: false,
          state: {},
        },
      ],
    },
  });
  assert.deepEqual(plan, {
    sourceId: "d1",
    assignments: [
      {
        member: "c".repeat(64),
        label: "Alex",
        rows: ["Bea"],
        fields: ["choice"],
        deadline: 0,
      },
    ],
  });
  // When everyone was revoked, assignment mode stays on with no people.
  assert.deepEqual(
    reusePlan({
      accessPlan: base,
      state: {
        assignments: [
          { ...base.assignments[0], revoked: true },
          { ...base.assignments[1], revoked: true },
        ],
      },
    }),
    { sourceId: "d1", assignments: [] },
  );
});

test("data changes report missing datasets and fields", () => {
  assert.deepEqual(dataChanges(app(), datasets), []);
  assert.deepEqual(
    dataChanges(
      app({
        data: {
          votes: [{ name: "Ari", choice: "Tacos", note: "", extra: "x" }],
          gone: [{ a: 1 }],
        },
      }),
      datasets,
    ),
    [
      "“votes” no longer has: extra.",
      "Attached data “gone” is no longer in this workspace.",
    ],
  );
});

test("last run recap lists what changed and what stayed unfinished", () => {
  const recap = lastRunRecap(app());
  assert.deepEqual(recap.changed, ["2 saves were made."]);
  assert.deepEqual(recap.unfinished, [
    "votes: note is empty in 1 of 2 rows.",
    "No saved summary yet.",
  ]);
  const done = lastRunRecap(
    app({
      closedAt: 1000,
      version: 1,
      summary: {
        text: "Summary",
        receipt,
        at: 1,
        rows: 2,
        totalRows: 2,
        capped: false,
      },
      questions: [
        {
          question: "Who?",
          answer: "Ari",
          receipt,
          at: 2,
          rows: 2,
          totalRows: 2,
          capped: false,
        },
      ],
      state: {
        votes: [
          { name: "Ari", choice: "Tacos", note: "x" },
          { name: "Bea", choice: "Salad", note: "y" },
        ],
      },
    }),
  );
  assert.deepEqual(done.changed, [
    "1 save was made.",
    "A Nexus summary was saved.",
    "1 answer was saved.",
  ]);
  assert.deepEqual(done.unfinished, []);
  const quiet = lastRunRecap(app({ version: 0, state: {}, data: {} }));
  assert.deepEqual(quiet.changed, []);
  assert.deepEqual(quiet.unfinished, [
    "No changes were saved.",
    "No saved summary yet.",
  ]);
});

test("assigned apps recap each person and do not claim no changes for the owner", () => {
  const recap = lastRunRecap(
    app({
      version: 0,
      accessPlan: {
        sourceId: "d1",
        assignments: [
          {
            member: "a".repeat(64),
            label: "Priya",
            rows: ["Ari"],
            fields: ["choice"],
            deadline: 1000,
          },
          {
            member: "b".repeat(64),
            label: "Alex",
            rows: ["Bea"],
            fields: ["choice"],
            deadline: 1000,
          },
        ],
      },
      state: {
        assignments: [
          {
            version: 2,
            state: { picked: "Tacos" },
            revoked: false,
            label: "Priya",
          },
          { version: 0, state: {}, revoked: false, label: "Alex" },
          { version: 0, state: {}, revoked: true, label: "Sam" },
        ],
      },
    }),
  );
  assert.ok(recap.changed.includes("Priya saved results."));
  assert.ok(recap.changed.includes("Sam: access was revoked."));
  assert.ok(recap.unfinished.includes("Alex made no saved changes."));
  assert.ok(!recap.unfinished.includes("No changes were saved."));
  assert.ok(
    !recap.unfinished.includes(
      "No result tables were found in the saved state.",
    ),
  );
  assert.ok(!recap.unfinished.includes("No saved summary yet."));
});

test("reuse summary counts kept settings and what still needs a decision", () => {
  const summary = reuseSummary(
    app({
      accessPlan: {
        sourceId: "d1",
        assignments: [
          {
            member: "a".repeat(64),
            label: "Priya",
            rows: ["Ari"],
            fields: ["choice"],
            deadline: 1000,
          },
        ],
      },
      state: {
        assignments: [
          {
            id: "s1",
            label: "Priya",
            member: "a".repeat(64),
            rows: ["Ari"],
            fields: ["choice"],
            deadline: 1000,
            revoked: false,
            state: {},
          },
        ],
      },
    }),
    datasets,
  );
  assert.deepEqual(summary.kept, [
    "Title and app code",
    "Fields for votes",
    "Access for Priya",
    "End time length",
  ]);
  assert.deepEqual(summary.check, ["Check the end time."]);
  const changed = reuseSummary(
    app({
      data: { votes: [{ name: "Ari", choice: "Tacos", gone: "x" }] },
    }),
    datasets,
  );
  assert.ok(changed.check.includes("“votes” no longer has: gone."));
  assert.ok(changed.check.includes("Choose who can open the app."));
});
