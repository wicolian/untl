import assert from "node:assert/strict";
import test from "node:test";
import {
  atAGlance,
  formatNumber,
  plainFieldName,
  plainTableName,
  readableTables,
} from "../src/readable";
import { readableCsv } from "../src/report";

const poll = [
  {
    name: "lunchpoll.options",
    rows: [
      { id: "pmxr9hwyw190", name: "Noodle bar" },
      { id: "abc123", name: "=1+1 Café" },
    ],
  },
  {
    name: "lunchpoll.votes",
    rows: [
      { id: "v1", voter: "Ari", placeId: "pmxr9hwyw190", tip: 5 },
      { id: "v2", voter: "Bea", placeId: "pmxr9hwyw190", tip: 3 },
      { id: "v3", voter: "Cy", placeId: "abc123", tip: 4 },
    ],
  },
];

test("plain names turn code names into readable labels", () => {
  assert.equal(plainTableName("lunchpoll.options"), "Options");
  assert.equal(plainTableName("lunchpoll.votes"), "Votes");
  assert.equal(
    plainTableName("lunchpoll.options", [
      "lunchpoll.options",
      "dinner.options",
    ]),
    "Lunchpoll options",
  );
  assert.equal(
    plainTableName("dinner.options", ["lunchpoll.options", "dinner.options"]),
    "Dinner options",
  );
  assert.equal(plainFieldName("placeId"), "Place");
  assert.equal(plainFieldName("place_id"), "Place");
  assert.equal(plainFieldName("voterName"), "Voter name");
  assert.equal(plainFieldName("id"), "ID");
  assert.equal(plainFieldName("valid"), "Valid");
});

test("readable tables replace ids with names and hide pure id columns", () => {
  const tables = readableTables(poll);
  assert.deepEqual(
    tables.map((table) => table.name),
    ["Options", "Votes"],
  );
  const votes = tables[1];
  assert.deepEqual(
    votes.columns.map((column) => column.label),
    ["Voter", "Place", "Tip"],
  );
  assert.deepEqual(
    votes.rows.map((row) => row.placeId),
    ["Noodle bar", "Noodle bar", "=1+1 Café"],
  );
  assert.deepEqual(votes.rawIds, [{ key: "placeId", label: "Place ID" }]);
  // Options id column is hidden.
  assert.deepEqual(
    tables[0].columns.map((column) => column.label),
    ["Name"],
  );
});

test("reference resolution never guesses on partial or ambiguous matches", () => {
  const partial = readableTables([
    {
      name: "options",
      rows: [
        { id: "a", name: "A" },
        { id: "b", name: "B" },
      ],
    },
    { name: "votes", rows: [{ placeId: "a" }, { placeId: "missing" }] },
  ]);
  assert.equal(partial[1].columns[0].reference, undefined);
  assert.equal(partial[1].rows[1].placeId, "missing");
  const ambiguous = readableTables([
    { name: "a.options", rows: [{ id: "x", name: "First" }] },
    { name: "b.options", rows: [{ id: "x", name: "Second" }] },
    { name: "votes", rows: [{ placeId: "x" }] },
  ]);
  assert.equal(ambiguous[2].columns[0].reference, undefined);
  assert.equal(ambiguous[2].rows[0].placeId, "x");
});

test("a table with only an id column keeps its values", () => {
  const tables = readableTables([
    { name: "options", rows: [{ id: "a" }, { id: "b" }] },
  ]);
  assert.deepEqual(
    tables[0].columns.map((column) => column.label),
    ["ID"],
  );
  assert.equal(
    readableCsv([{ name: "options", rows: [{ id: "a" }] }]),
    "Options\r\nID\r\na\r\n",
  );
});

test("readable CSV has plain names, names instead of ids and raw ids last", () => {
  const csv = readableCsv(poll);
  const lines = csv.split("\r\n");
  assert.equal(lines[0], "Options");
  assert.equal(lines[1], "Name");
  assert.equal(lines[2], "Noodle bar");
  assert.equal(lines[3], "'=1+1 Café");
  assert.equal(lines[5], "Votes");
  assert.equal(lines[6], "Voter,Place,Tip,Place ID");
  assert.equal(lines[7], "Ari,Noodle bar,5,pmxr9hwyw190");
  assert.equal(lines[9], "Cy,'=1+1 Café,4,abc123");
});

test("at a glance counts small columns with zero rows and sums numbers", () => {
  const glance = atAGlance([
    {
      name: "lunchpoll.options",
      rows: [
        { id: "o1", name: "Noodle bar" },
        { id: "o2", name: "=1+1 Café" },
        { id: "o3", name: "Taco stand" },
      ],
    },
    {
      name: "lunchpoll.votes",
      rows: [
        { id: "v1", placeId: "o1", amount: 10, note: "مرحبا" },
        { id: "v2", placeId: "o1", amount: 20, note: "hello" },
      ],
    },
  ]);
  const place = glance.counts.find((item) => item.column === "Place");
  assert.ok(place);
  assert.deepEqual(place!.counts, [
    { value: "Noodle bar", count: 2 },
    { value: "=1+1 Café", count: 0 },
    { value: "Taco stand", count: 0 },
  ]);
  const amount = glance.numbers.find((item) => item.column === "Amount");
  assert.deepEqual(amount, {
    table: "Votes",
    column: "Amount",
    sum: 30,
    average: 15,
    count: 2,
  });
  assert.equal(formatNumber(12.5), "12.5");
  const rtl = atAGlance([
    { name: "notes", rows: [{ note: "مرحبا" }, { note: "مرحبا" }] },
  ]);
  assert.deepEqual(rtl.counts[0].counts, [{ value: "مرحبا", count: 2 }]);
  const one = atAGlance([{ name: "one", rows: [{ n: 4 }] }]);
  assert.equal(one.numbers[0].sum, 4);
  assert.equal(one.numbers[0].average, 4);
  assert.deepEqual(atAGlance([]), { counts: [], numbers: [] });
});

test("plain number columns do not match numeric ids by accident", () => {
  const tables = readableTables([
    {
      name: "options",
      rows: [
        { id: 1, name: "One" },
        { id: 2, name: "Two" },
      ],
    },
    { name: "orders", rows: [{ quantity: 1 }, { quantity: 2 }] },
  ]);
  assert.equal(tables[1].columns[0].reference, undefined);
  assert.deepEqual(
    tables[1].rows.map((row) => row.quantity),
    [1, 2],
  );
  const named = readableTables([
    {
      name: "options",
      rows: [
        { id: 1, name: "One" },
        { id: 2, name: "Two" },
      ],
    },
    { name: "orders", rows: [{ optionId: 1 }, { optionId: 2 }] },
  ]);
  assert.ok(named[1].columns[0].reference);
  assert.deepEqual(
    named[1].rows.map((row) => row.optionId),
    ["One", "Two"],
  );
  const plural = readableTables([
    {
      name: "options",
      rows: [
        { id: 1, name: "One" },
        { id: 2, name: "Two" },
      ],
    },
    { name: "orders", rows: [{ options: 1 }, { options: 2 }] },
  ]);
  assert.ok(plural[1].columns[0].reference);
});

test("at a glance skips columns where every value is different or there are over 12 values", () => {
  const allDifferent = atAGlance([
    {
      name: "people",
      rows: [{ name: "Asha" }, { name: "Ben" }, { name: "Cara" }],
    },
  ]);
  assert.deepEqual(allDifferent.counts, []);
  const many = Array.from({ length: 13 }, (_, i) => [
    { group: "g" + i, note: "same" },
    { group: "g" + i, note: "same" },
  ]).flat();
  const over = atAGlance([{ name: "groups", rows: many }]);
  assert.equal(
    over.counts.some((item) => item.column === "Group"),
    false,
  );
  assert.ok(over.counts.some((item) => item.column === "Note"));
  const twelve = Array.from({ length: 12 }, (_, i) => [
    { group: "g" + i, note: "same" },
    { group: "g" + i, note: "same" },
  ]).flat();
  const allowed = atAGlance([{ name: "groups", rows: twelve }]);
  assert.ok(allowed.counts.some((item) => item.column === "Group"));
});

test("at a glance puts the column with the fewest different values first", () => {
  const rows = [
    { size: "small", kind: "a", colour: "red" },
    { size: "small", kind: "b", colour: "red" },
    { size: "large", kind: "c", colour: "red" },
    { size: "large", kind: "d", colour: "blue" },
    { size: "medium", kind: "e", colour: "blue" },
    { size: "medium", kind: "f", colour: "blue" },
  ];
  const glance = atAGlance([{ name: "things", rows }]);
  const labels = glance.counts.map((item) => item.column);
  assert.equal(labels[0], "Colour");
  assert.equal(labels[1], "Size");
  assert.ok(!labels.includes("Kind"));
});
test("a split poll counts the places and never sums vote timestamps", () => {
  const glance = atAGlance([{
    name: "votes",
    rows: [
      { name: "Maya", place: "Dosa House", updatedAt: 1797514700452 },
      { name: "Finn", place: "Pizza Corner", updatedAt: 1797514712268 },
    ],
  }]);
  assert.deepEqual(glance.numbers, []);
  assert.deepEqual(glance.counts, [{
    table: "Votes",
    column: "Place",
    counts: [{ value: "Dosa House", count: 1 }, { value: "Pizza Corner", count: 1 }],
  }]);
});
