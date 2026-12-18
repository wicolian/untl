// The design kit stays complete as it grows: every vendored file is in the catalog, every
// catalog import resolves, and the kit is locked for the agent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CATALOG, TEMPLATE, build, kitFiles } from "../scripts/catalog.mjs";
import { fileProblems } from "../scripts/add-component.mjs";
import { pathProblem } from "../run.mjs";

const catalog = JSON.parse(readFileSync(CATALOG, "utf8")).entries;

test("the catalog is generated from the vendored files and is up to date", () => {
  const { problems, text } = build();
  assert.deepEqual(problems, []);
  assert.equal(readFileSync(CATALOG, "utf8"), text, "run node sandbox/scripts/catalog.mjs");
});

test("every catalog import path exists and every vendored file is in the catalog", () => {
  for (const e of catalog) {
    const from = /from "@\/([^"]+)"/.exec(e.import)?.[1];
    assert.ok(from, `${e.name} has no @/ import`);
    assert.ok(["tsx", "ts"].some((x) => existsSync(join(TEMPLATE, "src", `${from}.${x}`))), `${e.name}: ${from} does not exist`);
  }
  const covered = new Set(catalog.map((e) => e.path));
  for (const f of kitFiles()) assert.ok(covered.has(f), `${f} is not in the catalog`);
});

test("the kit is locked for the agent and vendored code may not reach outside", () => {
  assert.match(pathProblem("src/components/blocks/charts.tsx"), /locked/);
  assert.match(pathProblem("src/components/blocks/new.tsx"), /locked/);
  assert.equal(pathProblem("src/components/Chart.tsx"), null);
  assert.deepEqual(fileProblems("a.tsx", "// see https://example.com\nexport const a = 1;"), []);
  for (const bad of ["fetch('/x')", "localStorage.x = 1", "eval('1')", "new Function('x')", "import('x')", "<img src=\"https://x\" />"])
    assert.equal(fileProblems("a.tsx", bad).length, 1, bad);
  for (const f of kitFiles()) assert.deepEqual(fileProblems(f, readFileSync(join(TEMPLATE, f), "utf8")), []);
});
