import test from "node:test";
import assert from "node:assert/strict";
import { draftManifest, parseManifest } from "../src/manifest";
import { readProposal } from "../src/planner";
const source = {
  id: "review-list",
  name: "Spring",
  createdAt: 1,
  items: [{ id: "1", title: "Alpha", detail: "", team: "A" }],
};
const now = +new Date(2026, 11, 16, 20, 38);
const deadline = +new Date(2026, 11, 18, 18, 0);
const plan = {
  version: 1,
  kind: "review",
  title: "Spring",
  reviewers: ["Asha", "Noor"],
  reviewsPerItem: 2,
  sourceId: source.id,
  deadline,
  topN: 1,
  rubric: ["Craft"],
};
test("import accepts a plan for the selected source and rejects authority or timing changes", () => {
  assert.deepEqual(parseManifest(JSON.stringify(plan), [source], now), plan);
  for (const change of [
    { version: 2 },
    { sourceId: "other" },
    { sendEmail: true },
    { reviewers: ["Asha", " asha "] },
    { reviewsPerItem: 3 },
    { deadline: now },
    { kind: "exec" },
  ]) {
    assert.throws(() => parseManifest({ ...plan, ...change }, [source], now));
  }
});
test("bind a generated plan to the current list and preserve the requested local time", () => {
  const response = {
    ...plan,
    sourceId: "active",
    deadline: "2026-12-18T18:00",
  };
  assert.deepEqual(
    readProposal("```json\n" + JSON.stringify(response) + "\n```", source, now),
    plan,
  );
  for (const change of [
    { sourceId: "guess" },
    { deadline: "2027-02-30T18:00" },
    { deadline: "2026-12-18T24:01" },
  ]) {
    assert.throws(() =>
      readProposal(JSON.stringify({ ...response, ...change }), source, now),
    );
  }
});
test("a template assigns the named people and requested coverage until Friday", () => {
  const m = draftManifest(
    "Create a judging room with Maya, Leo and Sam. Two reviews per project, close Friday at 6pm.",
    source,
    now,
  );
  assert.equal(m.kind, "review");
  assert.deepEqual(m.reviewers, ["Maya", "Leo", "Sam"]);
  assert.equal(m.reviewsPerItem, 2);
  assert.equal(m.deadline, deadline);
});
test("an explicit interval overrides a rounded model deadline", () => {
  const prompt = "Make a review with Asha and Noor. Close in two days.";
  const m = readProposal(
    JSON.stringify({
      ...plan,
      sourceId: "active",
      deadline: "2026-12-18T18:00",
    }),
    source,
    now,
    prompt,
  );
  assert.equal(m.deadline, +new Date(2026, 11, 18, 20, 38));
});

import { exportTemplate, importTemplate } from "../src/template";
test("portable templates carry structure only, then bind new names, data and time", () => {
  const now = +new Date(2026, 11, 16, 12, 40); // Wed 12:40 to Fri 18:00 is 53h 20m.
  const exported = exportTemplate(plan, now);
  assert.deepEqual(JSON.parse(exported), {
    format: "untl/v1",
    kind: "review",
    people: 2,
    reviewsPerItem: 2,
    rubric: ["Craft"],
    durationMinutes: 3200,
    topN: 1,
  });
  const copy = importTemplate(
    exported,
    { ...source, id: "second", name: "Fall" },
    now + 60000,
  );
  assert.equal(copy.sourceId, "second");
  assert.deepEqual(copy.reviewers, ["Reviewer 1", "Reviewer 2"]);
  assert.equal(copy.deadline, deadline + 60000);
  assert.throws(() =>
    importTemplate(
      JSON.stringify({ ...JSON.parse(exported), sourceId: "other" }),
      source,
      now,
    ),
  );
});

import { preview, resultTables } from "../src/projection";
test("custom app preview omits unselected columns and dangling relationships", () => {
  const context = {
    datasets: [
      {
        id: "teams",
        name: "Teams",
        provider: "csv" as const,
        description: "",
        fields: ["id", "phone"],
        key: "id",
        rows: [{ id: 1, phone: "hidden" }],
        origin: "",
        createdAt: now,
      },
      {
        id: "seats",
        name: "Seats",
        provider: "csv" as const,
        description: "",
        fields: ["team", "count"],
        key: "",
        rows: [{ team: 1, count: 12 }],
        origin: "",
        createdAt: now,
      },
    ],
    edges: [
      {
        id: "assignment",
        label: "belongs to",
        fromId: "seats",
        fromField: "team",
        toId: "teams",
        toField: "id",
      },
    ],
  };
  const a = { id: "teams", fields: ["id"] },
    b = { id: "seats", fields: ["count"] };
  assert.deepEqual(preview(context, [a, b]), {
    data: { Teams: [{ id: 1 }], Seats: [{ count: 12 }] },
    links: [],
  });
  assert.deepEqual(
    preview(context, [a, { ...b, fields: ["count", "team"] }]).links,
    [
      {
        from: "Seats",
        fromField: "team",
        to: "Teams",
        toField: "id",
        label: "belongs to",
      },
    ],
  );
  assert.throws(() => preview(context, [{ ...b, fields: ["phone"] }]));
});
test("app output offers flat result collections for reuse without flattening unrelated private state", () => {
  const rows = [
    { team: "A", count: 2 },
    { team: "B", count: 3 },
  ];
  assert.deepEqual(
    resultTables({
      orders: rows,
      notes: "private",
      mixed: [{ id: 1 }, { name: "A" }],
    }),
    [{ name: "orders", rows }],
  );
});

test("a closed app can reuse its namespaced signoffs separately from other state", () => {
  const rows = [
    { PR: "#8", change: "Studio signup" },
    { PR: "#10", change: "Idle app closeout" },
    { PR: "#11", change: "Worker inbox" },
  ];
  assert.deepEqual(
    resultTables({
      releaseChecklist: {
        signoffs: rows,
        settings: { private: true },
        mixed: [{ PR: "#8" }, { change: "Worker inbox" }],
        prototype: { hidden: rows },
      },
      "releaseChecklist.signoffs": [{ other: true }],
    }),
    [
      { name: "releaseChecklist.signoffs (2)", rows },
      { name: "releaseChecklist.signoffs", rows: [{ other: true }] },
    ],
  );
});

import {
  bindSpec,
  parseSpec,
  packSpec,
  unpackSpec,
  reviewAction,
} from "../src/ui/manifest";
test("component views bind only approved fields and reject ambiguous decision keys", () => {
  const spec = parseSpec({
    version: "untl/ui-v1",
    title: "Review suppliers",
    subtitle: "Compare <price> & delivery",
    source: "Suppliers",
    key: "id",
    label: "company",
    fields: ["id", "company"],
    blocks: ["compare", "review"],
    theme: "forest",
  });
  const rows = [{ id: 1, company: "River", secret: "withheld" }];
  const snap = { data: { Suppliers: rows }, links: [] };
  assert.deepEqual(bindSpec(spec, snap), [{ id: 1, company: "River" }]);
  const html = packSpec(spec);
  assert.deepEqual(unpackSpec(html), spec);
  assert.ok(!html.includes("<price>"));
  assert.ok(!html.includes("River") && !reviewAction(spec).includes("River"));
  assert.equal(unpackSpec("<html><h1>Welcome</h1></html>"), null);
  assert.throws(
    () =>
      bindSpec(spec, {
        data: { Suppliers: [...rows, { id: "1", company: "Hill" }] },
        links: [],
      }),
    /not unique/,
  );
  assert.throws(
    () => bindSpec(spec, { data: { Suppliers: [{ id: 1 }] }, links: [] }),
    /missing/,
  );
  for (const update of [
    { script: "unused" },
    { blocks: ["script"] },
    { fields: ["id", "company", "__proto__"] },
    { blocks: ["review", "review"] },
    { version: "untl/ui-v2" },
  ])
    assert.throws(() => parseSpec({ ...spec, ...update }));
});

import { suggestLinks } from "../src/suggestLinks";
import type { Dataset } from "../src/v2types";
test("link suggestions keep separate match counts for competing unique keys and never expose row values", () => {
  const target: Dataset = {
    id: "a",
    provider: "json",
    name: "Customers",
    description: "",
    fields: ["id"],
    key: "id",
    rows: [{ id: "01" }, { id: 2 }],
    createdAt: 1,
    origin: "",
  };
  const source: Dataset = {
    ...target,
    id: "orders",
    name: "Orders",
    fields: ["id", "customerId", "status"],
    rows: ["01", 2, 2, null, "1"].map((customerId, i) => ({
      id: i,
      customerId,
      status: customerId,
    })),
  };
  const other: Dataset = {
    ...target,
    id: "b",
    name: "Accounts",
    key: "customer_id",
    fields: ["customer_id"],
    rows: [{ customer_id: 1 }, { customer_id: "2" }],
  };
  const expected = {
    fromId: "orders",
    fromField: "customerId",
    toId: "a",
    toField: "id",
    matched: 3,
    missing: 1,
    unmatched: 1,
    total: 5,
    distinct: 2,
    maxFanIn: 2,
    ambiguous: true,
  };
  assert.deepEqual(suggestLinks([target, source, other], []), [
    expected,
    { ...expected, toId: "b", toField: "customer_id" },
  ]);
  assert.deepEqual(
    suggestLinks(
      [target, source],
      [{ ...expected, id: "edge", label: "customer" }],
    ),
    [],
  );
  assert.deepEqual(
    suggestLinks([{ ...target, rows: [{ id: 2 }, { id: "2" }] }, source], []),
    [],
  );
  assert.deepEqual(
    suggestLinks(
      [
        target,
        { ...source, rows: [{ customerId: "01" }, { customerId: "01" }] },
      ],
      [],
    ),
    [],
  );
});
