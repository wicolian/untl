"use strict";
// An app build takes longer than one web request may. So POST /api/builds only
// checks the request and stores a job, this same function runs the job in a
// second invocation, and the page asks GET /api/builds/{id} for the steps.
// The job and its progress are two rows that expire by themselves. The model
// key goes only into the builder's process environment, never into a row.
const {
  PutItemCommand,
  UpdateItemCommand,
} = require("@aws-sdk/client-dynamodb");
const { gzipSync, gunzipSync } = require("node:zlib");
const { spawn, execFile } = require("node:child_process");
const { mkdtemp, writeFile, readFile, rm } = require("node:fs/promises");
const path = require("node:path");

const TASK = "untl.build.v1";
const ROUTE = /^\/api\/builds\/([0-9a-f]{64})(\/cancel)?$/;
const KEEP_SECONDS = 86400;
const TICK_MS = 500;
// Kept back for the one-page fallback and for saving the version.
const SPARE_MS = 60000;
const LONGEST_MS = 150000;
// Past this a build that still says "running" has died with its function.
const DEAD_MS = 5 * 60000;
const STOPPED = "The build stopped before it finished. Please try again.";

module.exports = ({ db, TableName, key, get, load, save, readNexusKey, releaseBuildSlot, invokeSelf, nonce, hash, bin }) => {
  const id = (build) => "build:" + build;
  // Names always go through an alias: DynamoDB reserves words like "result".
  const change = (build, fields, only) =>
    db.send(
      new UpdateItemCommand({
        TableName,
        Key: key(id(build)),
        UpdateExpression: "SET " + Object.keys(fields).map((k) => `#${k} = :${k}`).join(", "),
        ExpressionAttributeNames: {
          ...Object.fromEntries(Object.keys(fields).map((k) => ["#" + k, k])),
          ...(only ? { "#state": "state" } : {}),
        },
        ExpressionAttributeValues: {
          ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [":" + k, v])),
          ...(only ? { ":only": { S: only } } : {}),
        },
        ...(only ? { ConditionExpression: "#state = :only" } : {}),
        ReturnValues: "ALL_NEW",
      }),
    );
  // A demo workspace reserves one of its five generations before a build starts.
  // A build that produced nothing (failed, stopped or cancelled before saving a
  // version) gives that generation back. Signed-up workspaces use a daily call
  // counter instead and are not changed here.
  async function refundDemo(scope) {
    if (typeof scope !== "string" || !scope.startsWith("demo:")) return;
    try {
      await db.send(
        new UpdateItemCommand({
          TableName,
          Key: key("nexus:workspace:" + scope),
          UpdateExpression: "ADD attempts :minus",
          ConditionExpression: "attribute_exists(attempts) AND attempts > :zero",
          ExpressionAttributeValues: { ":minus": { N: "-1" }, ":zero": { N: "0" } },
        }),
      );
    } catch (e) {
      if (e.name !== "ConditionalCheckFailedException")
        console.warn("Demo generation not refunded", e.name);
    }
  }
  const finish = (build, state, more = {}) =>
    change(build, {
      state: { S: state },
      ...Object.fromEntries(Object.entries(more).map(([k, v]) => [k, { S: v }])),
    });

  // Store the checked request and start it. The build slot goes with the job,
  // which gives it back when it ends.
  async function start({ scope, session, prepared, slot, expires }) {
    const build = nonce();
    const purgeAt = { N: String(expires || Math.floor(Date.now() / 1000) + KEEP_SECONDS) };
    const row = { scope: { S: scope }, purgeAt };
    await db.send(
      new PutItemCommand({
        TableName,
        Item: {
          ...key(id(build) + ":job"),
          ...row,
          payload: { B: gzipSync(Buffer.from(prepared)) },
          slot: { S: JSON.stringify(slot || null) },
          expires: { N: String(expires || 0) },
        },
      }),
    );
    await db.send(
      new PutItemCommand({
        TableName,
        Item: {
          ...key(id(build)),
          ...row,
          session: { S: hash(session) },
          state: { S: "queued" },
          started: { N: String(Date.now()) },
          steps: { S: "[]" },
        },
      }),
    );
    try {
      await invokeSelf({ task: TASK, id: build });
    } catch (e) {
      await refundDemo(scope);
      await finish(build, "failed", { message: STOPPED }).catch(() => {});
      throw e;
    }
    return { id: build, state: "running" };
  }

  // Reads only the progress row, so polling never loads the workspace.
  async function show(build, scope, session, stop) {
    const row = await get(id(build));
    if (!row || row.scope.S !== scope || row.session.S !== hash(session)) return null;
    if (stop) {
      await change(build, { cancel: { BOOL: true } });
      return { id: build, cancelled: true };
    }
    const started = Number(row.started.N);
    let state = row.state.S === "queued" ? "running" : row.state.S;
    let message = row.message?.S || "";
    if (state === "running" && Date.now() - started > DEAD_MS) {
      state = "failed";
      message = STOPPED;
    }
    return {
      id: build,
      state,
      startedAt: started,
      steps: JSON.parse(row.steps.S),
      ...(row.result ? { result: JSON.parse(row.result.S) } : {}),
      ...(message ? { error: message } : {}),
    };
  }

  // Run the builder and copy its steps to the progress row as they come.
  function run(build, prepared, nexusKey, remaining) {
    return new Promise((resolve, reject) => {
      const env = {
        ...process.env,
        UNTL_FIREWORKS_KEY: nexusKey,
        UNTL_BUILD_SECONDS: String(
          Math.floor(Math.max(30000, Math.min(LONGEST_MS, remaining() - SPARE_MS)) / 1000),
        ),
      };
      const child = spawn(bin, ["--build"], { env, stdio: ["pipe", "pipe", "ignore"] });
      let rest = "";
      let steps = "";
      let sent = "";
      let ending = null;
      let busy = false;
      const tick = async () => {
        if (busy) return;
        busy = true;
        try {
          if (remaining() < 12000) child.kill("SIGKILL");
          let row;
          if (steps && steps !== sent) {
            const now = steps;
            row = (await change(build, { steps: { S: now } })).Attributes;
            sent = now;
          } else row = await get(id(build));
          // The builder stops at its next safe point and reports what it used.
          if (row?.cancel?.BOOL) child.kill("SIGTERM");
        } catch (e) {
          console.error("Build progress not saved", e.name);
        } finally {
          busy = false;
        }
      };
      const timer = setInterval(tick, TICK_MS);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (text) => {
        const lines = (rest + text).split("\n");
        rest = lines.pop();
        for (const line of lines) {
          try {
            const said = JSON.parse(line);
            if (said.steps) steps = JSON.stringify(said.steps);
            if (said.ending) ending = said.ending;
          } catch {
            // Not one of ours.
          }
        }
      });
      child.on("error", (e) => {
        clearInterval(timer);
        reject(e);
      });
      child.on("close", async () => {
        clearInterval(timer);
        while (busy) await new Promise((r) => setTimeout(r, 20));
        if (steps && steps !== sent) await tick();
        if (ending) resolve(ending);
        else reject(Error("Builder stopped"));
      });
      child.stdin.on("error", () => {});
      child.stdin.end(prepared);
    });
  }

  // Put the finished app into a fresh copy of the workspace. Somebody may have
  // changed the workspace meanwhile, so a lost race is tried again.
  async function store(scope, job, ending, expires) {
    const license = await get("operator-license");
    for (let attempt = 0; ; attempt++) {
      const dir = await mkdtemp("/tmp/untl-build-");
      try {
        const { meta, bytes } = await load(scope);
        if (!meta || !license?.value) return { error: "This workspace has closed." };
        const file = path.join(dir, "account.db");
        const paper = path.join(dir, "operator.license");
        await writeFile(paper, license.value.S, { mode: 0o600 });
        await writeFile(file, bytes, { mode: 0o600 });
        const reply = await new Promise((resolve, reject) => {
          const child = execFile(
            bin,
            ["--build-save"],
            {
              cwd: dir,
              env: { ...process.env, UNTL_DB: file, UNTL_LICENSE_FILE: paper },
              maxBuffer: 5 * 1024 * 1024,
              timeout: 20000,
            },
            (e, out) => {
              if (e) return reject(Error("Build not saved"));
              try {
                resolve(JSON.parse(out));
              } catch {
                reject(Error("Build not saved"));
              }
            },
          );
          child.stdin.on("error", reject);
          child.stdin.end(
            JSON.stringify({ owner: job.owner, project: job.project, prompt: job.prompt, ending }),
          );
        });
        const changed = await readFile(file);
        if (!bytes.equals(changed) && !(await save(scope, meta, changed, expires, [])))
          return {
            error: "Workspace limit reached. Export existing results and remove unused sources.",
          };
        return reply;
      } catch (e) {
        const raced = ["ConcurrentChange", "TransactionCanceledException"].includes(e.name);
        if (!raced || attempt >= 5) throw e;
        await new Promise((r) => setTimeout(r, 60 * 2 ** attempt));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  }

  async function work(build, context) {
    if (typeof build !== "string" || !/^[0-9a-f]{64}$/.test(build)) return;
    const remaining = () => context?.getRemainingTimeInMillis?.() ?? 240000;
    try {
      // Lambda may deliver the same event twice. Only one gets the job.
      await change(build, { state: { S: "running" } }, "queued");
    } catch (e) {
      if (e.name === "ConditionalCheckFailedException") return;
      throw e;
    }
    const row = await get(id(build) + ":job");
    try {
      const prepared = gunzipSync(row.payload.B);
      const ending = await run(build, prepared, await readNexusKey(), remaining);
      const reply = await store(row.scope.S, JSON.parse(prepared), ending, Number(row.expires.N));
      if (reply.result) await finish(build, "done", { result: JSON.stringify(reply.result) });
      else {
        await refundDemo(row.scope.S);
        await finish(build, ending.cancelled ? "cancelled" : "failed", {
          message: reply.error || STOPPED,
        });
      }
    } catch (e) {
      console.error("Build failed", e.name);
      if (row?.scope?.S) await refundDemo(row.scope.S);
      await finish(build, "failed", { message: STOPPED }).catch(() => {});
    } finally {
      await releaseBuildSlot(row ? JSON.parse(row.slot.S) : null);
    }
  }

  return { TASK, ROUTE, start, show, work };
};
