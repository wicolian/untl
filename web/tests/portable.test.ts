import assert from "node:assert/strict";
import test from "node:test";
import { bindLayout, parseLayout, portable } from "../src/ui/portable";
import { packSpec, reviewAction, type Spec } from "../src/ui/manifest";
import type { Dataset } from "../src/v2types";

test("a review layout crosses workspaces without the original schema, source code, data or access", () => {
  const original: Spec = {
    version: "untl/ui-v1",
    title: "Private launch",
    subtitle: "Internal instructions",
    source: "Contracts",
    key: "contractNo",
    label: "vendor",
    fields: ["vendor", "contractNo", "secretAmount"],
    blocks: ["summary", "review", "table"],
    theme: "forest",
  };
  const exported = JSON.stringify(portable(original));
  const wire = JSON.parse(exported);
  assert.deepEqual(wire, {
    format: "untl/layout-v1",
    theme: "forest",
    blocks: ["summary", "review", "table"],
    roles: ["label", "key", "detail"],
  });
  for (const extra of [
    { server: "code" },
    { html: "code" },
    { accessPlan: {} },
    { rows: [] },
    { title: "private" },
    { theme: "custom" },
    { roles: ["label", "key", "contractNo"] },
    { roles: ["key-label", "label"] },
    { blocks: ["script"] },
  ]) {
    assert.throws(() => parseLayout({ ...wire, ...extra }));
  }
  const destination: Dataset = {
    id: "ds-2",
    name: "Shipments",
    description: "",
    provider: "json",
    key: "tracking",
    fields: ["tracking", "city", "eta", "phone"],
    rows: [{ tracking: "s-1", city: "Pune", eta: 2, phone: "excluded" }],
    createdAt: 10,
    origin: "",
  };
  const fields = ["city", "tracking", "eta"];
  const rebound = bindLayout(wire, destination, fields, "Delivery review");
  assert.equal(rebound.source, "Shipments");
  assert.equal(rebound.key, "tracking");
  assert.equal(rebound.label, "city");
  assert.deepEqual(rebound.fields, fields);
  const result = packSpec(rebound) + reviewAction(rebound);
  assert.doesNotMatch(
    result,
    /Contracts|contractNo|secretAmount|vendor|Private launch|Internal instructions|Pune|s-1|phone|excluded/,
  );
  assert.match(result, /Shipments/);
  assert.throws(() =>
    bindLayout(wire, destination, ["tracking", "city", "eta"], "Wrong key"),
  );
  assert.throws(() =>
    bindLayout(wire, destination, ["city", "tracking", "city"], "Duplicate"),
  );
  assert.throws(() =>
    bindLayout(wire, destination, ["city", "tracking", "missing"], "Missing"),
  );
  assert.throws(() =>
    bindLayout(
      wire,
      { ...destination, rows: [...destination.rows, ...destination.rows] },
      fields,
      "Invalid identifiers",
    ),
  );
});
