import assert from "node:assert/strict";
import test from "node:test";
import {
  csvCell,
  csvFileName,
  missingItems,
  reportTotals,
  resultsCsv,
} from "../src/report";

test("CSV cells are quoted and formula starts are neutralised", () => {
  assert.equal(csvCell("plain"), "plain");
  assert.equal(csvCell("a,b"), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell("line\nbreak"), '"line\nbreak"');
  assert.equal(csvCell("=SUM(A1:A2)"), "'=SUM(A1:A2)");
  assert.equal(csvCell("+1+1"), "'+1+1");
  assert.equal(csvCell("-2"), "'-2");
  assert.equal(csvCell("@cmd"), "'@cmd");
  assert.equal(csvCell(" =cmd"), "' =cmd");
  assert.equal(
    csvCell('=HYPERLINK("http://x","y")'),
    '"\'=HYPERLINK(""http://x"",""y"")"',
  );
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(false), "false");
  assert.equal(csvCell(0), "0");
  assert.equal(csvCell(-2), "-2");
});

test("results CSV lists each table with its fields and rows", () => {
  const csv = resultsCsv([
    {
      name: "votes",
      rows: [
        { name: "Ari", choice: "=Tacos" },
        { name: "Bea", choice: "Salad" },
      ],
    },
    { name: "Notes, extra", rows: [{ note: "a,b" }] },
  ]);
  assert.equal(
    csv,
    [
      "votes",
      "name,choice",
      "Ari,'=Tacos",
      "Bea,Salad",
      "",
      '"Notes, extra"',
      "note",
      '"a,b"',
      "",
    ].join("\r\n"),
  );
  assert.equal(resultsCsv([]), "");
  assert.equal(csvFileName("Team Lunch Poll!"), "team-lunch-poll-results.csv");
  assert.equal(csvFileName("   "), "untl-app-results.csv");
});

test("totals and what is missing follow the saved results", () => {
  const tables = [
    {
      name: "votes",
      rows: [
        { name: "Ari", choice: "Tacos" },
        { name: "Bea", choice: "" },
      ],
    },
  ];
  assert.deepEqual(reportTotals(tables, 3, 1), {
    tables: 1,
    rows: 2,
    saves: 3,
    answers: 1,
  });
  const missing = missingItems(tables, { votes: tables[0].rows }, 3);
  assert.deepEqual(missing, [
    "votes: choice is empty in 1 of 2 rows.",
    "No saved summary yet.",
  ]);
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
  const capped = missingItems(tables, { votes: tables[0].rows }, 3, {
    text: "Summary",
    receipt,
    at: 1,
    rows: 1,
    totalRows: 5,
    capped: true,
  });
  // A changed vote can leave the row count unchanged.
  const votes = [{ name: "Ari", choice: "Pizza" }];
  const summary = {
    text: "One vote for tacos",
    receipt,
    at: 1,
    rows: 1,
    totalRows: 1,
    capped: false,
    resultVersion: 1,
  };
  const gaps = (version: number) =>
    missingItems([{ name: "votes", rows: votes }], { votes }, version, summary);
  assert.deepEqual(gaps(1), []);
  assert.deepEqual(gaps(2), ["No verified summary for these results."]);
  assert.ok(
    capped.includes(
      "The saved summary used 1 of 5 rows; 4 rows were left out.",
    ),
  );
  assert.deepEqual(missingItems([], {}, 0), [
    "No saved changes. The app closed without any results.",
    "No result tables were found in the saved state.",
    "No saved summary yet.",
  ]);
  const big = { rows: Array.from({ length: 501 }, (_, i) => ({ n: i })) };
  const large = missingItems([{ name: "rows", rows: big.rows }], big, 1);
  assert.ok(
    large.includes("1 result table has more than 500 rows and is not shown."),
  );
  const onlyLarge = missingItems([], big, 1);
  assert.ok(
    onlyLarge.includes(
      "1 result table has more than 500 rows and is not shown.",
    ),
  );
  assert.ok(
    !onlyLarge.includes("No result tables were found in the saved state."),
  );
  assert.deepEqual(missingItems([], {}, 0, undefined, undefined, false), [
    "No saved changes yet.",
    "No result tables were found in the saved state.",
    "No saved summary yet.",
  ]);
});
