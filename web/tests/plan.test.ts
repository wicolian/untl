import test from "node:test";
import assert from "node:assert/strict";
import {
  parsePlan,
  planProblems,
  removeTable,
  renameTable,
  type Plan,
} from "../src/editor/plan";
import { fillPrompt, galleryPrompts } from "../src/prompts";

const objects = [
  { name: "Deals", fields: ["deal_id", "name", "stage", "discount_pct"] },
];

function plan(edit: (p: Plan) => void = () => {}): Plan {
  const base: Plan = {
    purpose: "Approve discount requests.",
    who: "Sales reps and managers.",
    starter: "approval",
    screens: [
      {
        name: "Requests",
        shows: "Deals over the limit",
        reads: [{ object: "Deals", fields: ["name", "discount_pct"] }],
      },
    ],
    tables: [{ name: "approvals", columns: ["deal", "status"] }],
    actions: [
      {
        label: "Approve or reject",
        who: "team",
        writes: ["approvals"],
        does: "Records the decision.",
      },
    ],
    rowRule: "One decision per deal; the team decides once.",
    end: { kind: "stage", value: "Closed Won" },
  };
  edit(base);
  return base;
}

test("the plan panel refuses a plan that names data or tables it does not have", () => {
  assert.deepEqual(planProblems(plan(), objects), []);
  assert.ok(
    planProblems(
      plan((p) => {
        p.screens[0].reads[0].fields.push("margin");
      }),
      objects,
    ).some((why) => why.includes("no field margin")),
  );
  assert.ok(
    planProblems(
      plan((p) => {
        p.actions[0].writes = ["ledger"];
      }),
      objects,
    ).some((why) => why.includes("not a table")),
  );
  assert.ok(
    planProblems(
      plan((p) => {
        p.end = { kind: "date", value: "" };
      }),
      objects,
    ).some((why) => why.includes("end date")),
  );
});

test("renaming and removing a table keeps the actions that write it in step", () => {
  const renamed = renameTable(plan(), "approvals", "decisions");
  assert.deepEqual(renamed.tables.map((t) => t.name), ["decisions"]);
  assert.deepEqual(renamed.actions[0].writes, ["decisions"]);
  assert.deepEqual(planProblems(renamed, objects), []);
  const removed = removeTable(plan(), "approvals");
  assert.equal(removed.tables.length, 0);
  assert.deepEqual(removed.actions[0].writes, []);
  assert.ok(planProblems(removed, objects).length > 0);
});

test("a malformed plan reply is refused and every gallery prompt fills its chips", () => {
  assert.throws(() => parsePlan({ purpose: "x" }));
  assert.throws(() => parsePlan(null));
  assert.ok(parsePlan(plan()));
  assert.equal(galleryPrompts.length, 16);
  for (const prompt of galleryPrompts) {
    const text = fillPrompt(prompt, {});
    assert.ok(!/\{\w+\}/.test(text), prompt.id + " left a chip empty: " + text);
    assert.ok(!/[—–]/.test(text), prompt.id + " has a dash");
  }
});
