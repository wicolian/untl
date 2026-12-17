import assert from "node:assert/strict";
import test from "node:test";
import { publishCohorts } from "../src/scorecards";

test("small cohorts and dominated cohorts are suppressed", () => {
  const cohorts = [
    { key: "small", companies: 9, largestShare: 0.2, value: 80 },
    { key: "ok", companies: 10, largestShare: 0.3, value: 75 },
    { key: "dominated", companies: 12, largestShare: 0.5, value: 90 },
  ];
  const out = publishCohorts(cohorts, 10, 0.4);
  assert.deepEqual(out.published.map((c) => c.key), ["ok"]);
  assert.equal(out.suppressed, 2);
  assert.equal(out.published[0].value, 75);
  assert.equal(cohorts.length, 3);
});

test("minimum group size and share must be sensible", () => {
  assert.throws(() => publishCohorts([], 1), /minGroupSize/);
  assert.throws(() => publishCohorts([], 10, 1), /maxShare/);
  assert.equal(publishCohorts([], 10).published.length, 0);
});
