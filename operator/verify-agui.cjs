// Local checks for hosted AG-UI event sync (agui.js): two polls of the same
// run that read the build row at different moments can never shrink the
// stored event list or move its cursor backwards. No AWS, no network: the
// DynamoDB client is a small in-memory table that honours the condition.
// Run: node --test operator/verify-agui.cjs
"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const Module = require("node:module");

class Command {
  constructor(input) {
    this.input = input;
    this.name = this.constructor.name;
  }
}
class UpdateItemCommand extends Command {}
class PutItemCommand extends Command {}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "@aws-sdk/client-dynamodb") return { UpdateItemCommand, PutItemCommand };
  return originalLoad.call(this, request, parent, isMain);
};
const makeAgui = require("./agui.js");
Module._load = originalLoad;

const copy = (row) => JSON.parse(JSON.stringify(row));

// The two update shapes agui.js sends: an unconditional SET (old code) and a
// SET guarded by "attribute_not_exists(#v)" or "#v = :seen".
function table() {
  const rows = new Map();
  const db = {
    async send(command) {
      const input = command.input;
      const id = input.Key.id.S;
      const row = rows.get(id) || {};
      const names = input.ExpressionAttributeNames || {};
      const values = input.ExpressionAttributeValues || {};
      const condition = input.ConditionExpression;
      if (condition) {
        const version = row[names["#v"]];
        const ok =
          condition === "attribute_not_exists(#v)"
            ? version === undefined
            : condition === "#v = :seen"
              ? version?.N === values[":seen"].N
              : assert.fail("Unexpected condition " + condition);
        if (!ok) {
          const e = Error("The conditional request failed");
          e.name = "ConditionalCheckFailedException";
          throw e;
        }
      }
      const body = input.UpdateExpression.replace(/^SET /, "");
      for (const part of body.split(", ")) {
        const [name, value] = part.split(" = ");
        row[names[name]] = values[value];
      }
      rows.set(id, row);
      return {};
    },
  };
  return { rows, db };
}

function step(n, state = "ok") {
  return { id: n, kind: "write", state, text: "Write part " + n, ms: 10 };
}

test("a poll that read an older build row never shrinks the stored events", async () => {
  const { rows, db } = table();
  const run = "a".repeat(64);
  const scope = "account:" + "b".repeat(64);
  const buildKey = "build:" + run;
  rows.set(buildKey, {
    scope: { S: scope },
    session: { S: "session" },
    state: { S: "running" },
    aguiThreadId: { S: "thread" },
    steps: { S: JSON.stringify([step(1)]) },
  });
  // Poll B read the row now, while the build had one step...
  const stale = copy(rows.get(buildKey));
  // ...then the builder wrote two more steps before poll A read it.
  rows.get(buildKey).steps = { S: JSON.stringify([step(1), step(2), step(3, "run")]) };

  let staleReads = 0;
  const agui = (reader) =>
    makeAgui({
      db,
      TableName: "workspaces",
      key: (id) => ({ id: { S: id } }),
      get: reader,
      builds: { expire: async (_id, row) => row },
      nonce: () => run,
      hash: (value) => value,
    });
  const live = async (id) => (rows.has(id) ? copy(rows.get(id)) : null);
  const pollA = agui(live);
  const pollB = agui(async (id) => {
    if (id === buildKey && staleReads++ === 0) return copy(stale);
    return live(id);
  });

  const a = await pollA.show(run, scope, "session", false, "after=0");
  const storedAfterA = JSON.parse(rows.get(buildKey).aguiEvents.S).length;
  assert.equal(a.next, storedAfterA);

  // Poll B finishes last with its older read.
  const b = await pollB.show(run, scope, "session", false, "after=0");
  const stored = JSON.parse(rows.get(buildKey).aguiEvents.S);
  assert.ok(stored.length >= storedAfterA, `stored list shrank from ${storedAfterA} to ${stored.length}`);
  assert.ok(b.next >= a.next, `poll B moved the cursor back from ${a.next} to ${b.next}`);
  // Every call started by poll A is still in the stored list exactly once.
  for (const callId of ["call-1", "call-2", "call-3"]) {
    const starts = stored.filter((e) => e.type === "TOOL_CALL_START" && e.toolCallId === callId);
    assert.equal(starts.length, 1, callId);
  }

  // The build finishes: the next poll appends the terminal events once.
  rows.get(buildKey).state = { S: "failed" };
  rows.get(buildKey).message = { S: "The app could not be built. Please try again." };
  const done = await pollA.show(run, scope, "session", false, "after=" + b.next);
  assert.equal(done.done, true);
  assert.equal(done.events.filter((e) => e.type === "RUN_ERROR").length, 1);
  const again = await pollA.show(run, scope, "session", false, "after=" + done.next);
  assert.equal(again.events.length, 0, "terminal events are not repeated");
});

test("a hosted preview is scoped to the run session and advances once per passing bundle", async () => {
  const { rows, db } = table();
  const run = "c".repeat(64);
  const id = "build:" + run;
  const row = { scope: { S: "owner" }, session: { S: "alice" }, state: { S: "running" },
    steps: { S: "[]" }, previewStep: { N: "4" } };
  rows.set(id, row);
  rows.set(id + ":preview", { step: { N: "4" }, html: { B: require("node:zlib").gzipSync("<p>draft</p>") } });
  const runs = makeAgui({ db, key: value => ({ id: { S: value } }), get: async key => rows.get(key),
    builds: { expire: async (_, value) => value }, hash: value => value });
  const read = (query, session = "alice", scope = "owner") => runs.show(run, scope, session, false, query);
  const page = await read("after=0");
  assert.equal(page.events.at(-1).delta[0].value, "events?preview=4");
  assert.ok(!JSON.stringify(page).includes("draft"));
  assert.deepEqual((await read("after=" + page.next)).events, []);
  assert.deepEqual(await read("preview=4"), { html: "<p>draft</p>" });
  assert.equal(await read("preview=4", "bob"), null);
  assert.equal(await read("preview=4", "alice", "other"), null);
  assert.equal(await read("preview=5"), null);
  row.previewStep = { N: "7" };
  const next = await read("after=" + page.next);
  assert.equal(next.events.length, 1);
  assert.equal(next.events[0].delta[0].value, "events?preview=7");
  assert.equal(await read("preview=4"), null);
});
