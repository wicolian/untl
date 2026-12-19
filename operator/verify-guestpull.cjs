// The guest runtime's source-read task: strict input, the connection key as the
// child's only secret, and the Rust answer passed through without the
// credential. A fake binary stands in for `untl --guest-pull`.
// Run: node --test operator/verify-guestpull.cjs
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtempSync, writeFileSync, chmodSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const make = require("./guestpull.js");

const dir = mkdtempSync(path.join(tmpdir(), "guestpull-"));
const seen = path.join(dir, "seen.json");
const bin = path.join(dir, "untl");
writeFileSync(
  bin,
  `#!${process.execPath}
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  require("node:fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env, input: JSON.parse(input) }));
  const req = JSON.parse(input);
  if (req.source === "postgres") return console.log(JSON.stringify({ error: "The database address 10.0.0.5 is a private address.", status: 400 }));
  console.log(JSON.stringify({ rows: [{ owner_email: req.email, name: "Acme" }], label: "CSV upload", sealed: "" }));
});
`,
);
chmodSync(bin, 0o755);

const request = {
  op: "connect", app: "a".repeat(32), email: "ana@acme.test", source: "csv",
  body: { csv: "name\nAcme" }, tables: { accounts: {} }, table: "accounts", field: "owner_email",
};

test("only the connection key reaches the child; rows pass through", async () => {
  process.env.AWS_SECRET_ACCESS_KEY = "must-not-leak";
  const pull = make({ readConnectorsKey: async () => "k".repeat(64), bin });
  const out = await pull.work({ task: pull.TASK, request });
  assert.deepEqual(out, { ok: true, rows: [{ owner_email: "ana@acme.test", name: "Acme" }], label: "CSV upload", sealed: "" });
  const got = JSON.parse(readFileSync(seen, "utf8"));
  assert.deepEqual(got.argv, ["--guest-pull"]);
  assert.equal(got.env.UNTL_CONNECTORS_KEY, "k".repeat(64));
  assert.equal(got.env.AWS_SECRET_ACCESS_KEY, undefined);
  assert.deepEqual(got.input, request);
});

test("a refused source comes back as the plain message", async () => {
  const pull = make({ readConnectorsKey: async () => "k".repeat(64), bin });
  const out = await pull.work({ request: { ...request, source: "postgres", body: { url: "postgres://u:p@10.0.0.5/db" } } });
  assert.equal(out.ok, false);
  assert.equal(out.status, 400);
  assert.match(out.error, /private/);
});

test("bad requests and a missing key never start the reader", async () => {
  let started = 0;
  const run = () => { started++; throw Error("must not run"); };
  const pull = make({ readConnectorsKey: async () => "k".repeat(64), bin, run });
  for (const bad of [
    null, { ...request, extra: 1 }, { ...request, op: "delete" }, { ...request, email: 7 },
    { ...request, op: "refresh" }, { ...request, body: undefined },
  ]) {
    const out = await pull.work({ request: bad });
    assert.equal(out.status, 400, JSON.stringify(bad));
  }
  const nokey = make({ readConnectorsKey: async () => "", bin, run });
  assert.equal((await nokey.work({ request })).status, 503);
  assert.equal(started, 0);
});
