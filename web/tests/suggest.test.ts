import test from "node:test";
import assert from "node:assert/strict";
import { suggestApps } from "../src/suggest";

// The demo workspace's sample map: two connected lists with untyped fields.
const customers = {
  id: "list/c",
  name: "Customers",
  kind: "list",
  fields: ["name", "email", "plan", "city"].map((name) => ({ name, type: "field" })),
};
const orders = {
  id: "list/o",
  name: "Orders",
  kind: "list",
  fields: ["number", "customer", "total", "placed"].map((name) => ({ name, type: "field" })),
};

test("the sample map suggests a Sales POC on Orders and an Admin console, the same every time", () => {
  const first = suggestApps([customers, orders]);
  assert.deepEqual(
    first.map((s) => [s.starter, s.object?.name]),
    [
      ["sales-poc", "Orders"],
      ["admin-console", "Customers"],
    ],
  );
  // Untyped list fields are typed by name, so the draft gets a number and a date column.
  assert.deepEqual(
    first[0].object?.fields.filter((f) => f.type !== "text"),
    [
      { name: "total", type: "number" },
      { name: "placed", type: "date" },
    ],
  );
  assert.deepEqual(suggestApps([customers, orders]), first);
  // People plus submissions adds the portal; an empty map suggests nothing.
  const subs = { id: "list/s", name: "Submissions", kind: "list", fields: [{ name: "title", type: "text" }] };
  assert.equal(suggestApps([customers, orders, subs])[0].starter, "hackathon");
  // An app table opened from a suggestion does not replace the connected list it came from.
  const records = { id: "t/r", name: "records", kind: "table", fields: [{ name: "status", type: "text" }] };
  assert.equal(suggestApps([records, customers, orders]).at(-1)?.object?.name, "Customers");
  assert.deepEqual(suggestApps([]), []);
});
