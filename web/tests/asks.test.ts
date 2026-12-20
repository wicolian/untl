import assert from "node:assert/strict";
import test from "node:test";
import { addAsk, emailList, listName, plainReason, readCsv, ruleLine, viewAs } from "../src/editor/asks";

test("a failed build reason is said in plain words", () => {
  assert.match(plainReason("TypeError: Failed to fetch"), /could not reach the server/);
  assert.match(plainReason("request timed out after 90s"), /took too long/);
  assert.match(plainReason("401 Unauthorized"), /refused the key/);
  assert.match(plainReason("429 Too Many Requests"), /busy right now/);
  assert.match(plainReason('{"error":"x"}'), /stopped without a reason/);
  assert.match(plainReason(""), /stopped without a reason/);
  assert.equal(plainReason("The provider needs billing credit."), "The provider needs billing credit.");
  const long = plainReason("x".repeat(400));
  assert.ok(long.length <= 218 && long.endsWith("…"));
});

test("the row rule sentence says what link visitors and signed-in people see", () => {
  assert.equal(ruleLine(null, "link"), "Everyone with the link sees all rows.");
  assert.match(ruleLine(null, "domain"), /no rows until you set a rule/);
  assert.equal(ruleLine({ kind: "all" }, "people"), "Everyone sees all rows.");
  const match = { kind: "match", field: "owner_email", by: "email" } as const;
  assert.match(ruleLine(match, "domain"), /^Each signed-in person sees rows where owner_email matches their email\.$/);
  assert.match(ruleLine(match, "link"), /People with only the link see no rows\./);
});

test("View as shows only the rows one person would see", () => {
  const rows = [
    { owner: "ana@acme.com", n: 1 },
    { owner: "bo@acme.com", n: 2 },
    { owner: "cy@other.io", n: 3 },
    { owner: "", n: 4 },
  ];
  assert.deepEqual(viewAs(rows, { kind: "match", field: "owner", by: "email" }, " ANA@acme.com ")?.map((r) => r.n), [1]);
  assert.deepEqual(viewAs(rows, { kind: "match", field: "owner", by: "domain" }, "zed@acme.com")?.map((r) => r.n), [1, 2]);
  assert.equal(viewAs(rows, { kind: "all" }, "x@y.z")?.length, 4);
  assert.deepEqual(viewAs(rows, null, "x@y.z"), []);
  // A rule it cannot check on these rows gives null, never a wrong preview.
  assert.equal(viewAs(rows, { kind: "match", field: "missing", by: "email" }, "ana@acme.com"), null);
  assert.equal(viewAs(rows, { kind: "match", field: "owner", by: "company" }, "ana@acme.com"), null);
  assert.equal(viewAs([], { kind: "match", field: "owner", by: "email" }, "ana@acme.com"), null);
});

test("a pasted email list keeps each valid address once", () => {
  assert.deepEqual(emailList("Ana@acme.com, bo@acme.com;ana@acme.com\nnot-an-email"), ["ana@acme.com", "bo@acme.com"]);
});

test("the CSV reader handles quotes, new lines and numbers", () => {
  const { fields, rows } = readCsv('\uFEFFName,"Seats, total",Name\r\n"Acme ""Co""",12,x\n"Line\nbreak",,y\n');
  assert.deepEqual(fields, ["name", "seats_total", "name_2"]);
  assert.deepEqual(rows, [
    { name: 'Acme "Co"', seats_total: 12, name_2: "x" },
    { name: "Line\nbreak", seats_total: null, name_2: "y" },
  ]);
  assert.throws(() => readCsv("only,a,header\n"), /no data rows/);
  assert.throws(() => readCsv("a\n" + "1\n".repeat(501)), /at most 500/);
});

test("a list name comes from the file name", () => {
  assert.match(listName("Q3 Usage Export.csv"), /^[a-z0-9_]+$/);
});

test("a repeated data check keeps one answerable card and its original prompt", () => {
  const request = "Build an employee expense report with a monthly breakdown by department.";
  const first = {
    id: "first", at: 1, request, tool: "ask_data" as const,
    args: { subject: "employee", title: "Where does employee data come from?", why: "", sources: [], lists: [] },
  };
  const repeated = { ...first, id: "second", at: 2 };
  const open = addAsk([first], repeated);
  assert.deepEqual(open.map(a => [a.id, a.request]), [["first", request]]);
  const changed = addAsk(open, { ...repeated, request: "Show expenses by team" });
  assert.deepEqual(changed.map(a => a.id), ["second"]);
});
