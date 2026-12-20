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
  //
  // Each reservation is its own attribute, run_<slot owner>, on the workspace
  // counter: a plan or another run reserved in between adds its own marker and
  // never replaces this one, so each run is refunded at most once and only by
  // its own id. reserveNexus in index.js puts this update in its transaction.
  function reserveDemo(scope, reservation, ttl, limit) {
    return {
      Update: {
        TableName,
        Key: key("nexus:workspace:" + scope),
        UpdateExpression: "SET purgeAt = :ttl, #reservation = :one ADD attempts :one",
        ExpressionAttributeNames: { "#reservation": "run_" + reservation },
        ConditionExpression:
          "attribute_not_exists(attempts) OR attempts < :limit",
        ExpressionAttributeValues: {
          ":one": { N: "1" },
          ":limit": { N: String(limit) },
          ":ttl": { N: String(ttl) },
        },
      },
    };
  }
  async function refundDemo(scope, reservation) {
    if (typeof scope !== "string" || !scope.startsWith("demo:")) return;
    try {
      await db.send(
        new UpdateItemCommand({
          TableName,
          Key: key("nexus:workspace:" + scope),
          // Jobs queued before this change have no reservation marker.
          UpdateExpression: (reservation ? "REMOVE #reservation " : "") + "ADD attempts :minus",
          ConditionExpression: (reservation ? "attribute_exists(#reservation) AND " : "") + "attempts > :zero",
          ...(reservation ? { ExpressionAttributeNames: { "#reservation": "run_" + reservation } } : {}),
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
  async function start({ scope, session, prepared, slot, expires, threadId, snapshot }) {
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
          ...(slot?.owner ? { reservation: { S: slot.owner } } : {}),
          ...(threadId ? {
            aguiThreadId: { S: threadId },
            aguiSnapshot: { S: JSON.stringify(snapshot || null) },
          } : {}),
          state: { S: "queued" },
          started: { N: String(Date.now()) },
          steps: { S: "[]" },
        },
      }),
    );
    try {
      await invokeSelf({ task: TASK, id: build });
    } catch (e) {
      // A lost acknowledgement can race a worker that already claimed it.
      try {
        await change(build, { state: { S: "failed" }, message: { S: STOPPED } }, "queued");
      } catch (failure) {
        if (failure.name === "ConditionalCheckFailedException") return { id: build, state: "running" };
        throw failure;
      }
      throw e;
    }
    return { id: build, state: "running" };
  }

  // The host may terminate a worker before its finally block runs.
  async function expire(build, row) {
    if (!["queued", "running"].includes(row.state.S) || Date.now() - Number(row.started.N) <= DEAD_MS) return row;
    try {
      const failed = await change(build, { state: { S: "failed" }, message: { S: STOPPED } }, row.state.S);
      await refundDemo(row.scope.S, row.reservation?.S);
      return failed.Attributes;
    } catch (e) {
      if (e.name === "ConditionalCheckFailedException") return get(id(build));
      throw e;
    }
  }

  // Reads only the progress row, so polling never loads the workspace.
  async function show(build, scope, session, stop) {
    let row = await get(id(build));
    if (!row || row.scope.S !== scope || row.session.S !== hash(session)) return null;
    if (stop) {
      await change(build, { cancel: { BOOL: true } });
      return { id: build, cancelled: true };
    }
    row = await expire(build, row);
    const started = Number(row.started.N);
    const state = row.state.S === "queued" ? "running" : row.state.S;
    const message = row.message?.S || "";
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
  function run(build, prepared, nexusKey, remaining, progress) {
    return new Promise((resolve, reject) => {
      const env = {
        ...process.env,
        UNTL_FIREWORKS_KEY: nexusKey,
        UNTL_BUILD_SECONDS: String(
          Math.floor(Math.max(30000, Math.min(LONGEST_MS, remaining() - SPARE_MS)) / 1000),
        ),
      };
      const child = spawn(bin, ["--build"], { env, stdio: ["pipe", "pipe", "pipe"] });
      const lines = require("node:readline").createInterface({ input: child.stderr });
      lines.on("line", (line) => {
        if (/^Nexus HTTP [0-9]{3} (context|quota|access|policy|other)$/.test(line)) console.warn(line);
      });
      let rest = "";
      let steps = "";
      let sent = "";
      // Keep one short-lived bundle outside the progress row. Its bytes must
      // never enter the event history or count against that row's size limit.
      let pendingPreview = null;
      let preview = null;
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
            const fields = { steps: { S: now } };
            const current = preview;
            if (current) {
              try {
                await db.send(new PutItemCommand({
                  TableName,
                  Item: {
                    ...key(id(build) + ":preview"),
                    html: { B: gzipSync(current.html) },
                    step: { N: String(current.id) },
                    purgeAt: { N: String(Math.min(Number(progress.purgeAt.N), Math.floor(Date.now() / 1000) + 3600)) },
                  },
                }));
                fields.previewStep = { N: String(current.id) };
              } catch (e) {
                console.warn("Build preview not saved", e.name);
              }
            }
            row = (await change(build, fields)).Attributes;
            if (preview === current && fields.previewStep) preview = null;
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
            if (progress.aguiThreadId && said.preview?.html && Number.isSafeInteger(said.preview.id))
              pendingPreview = said.preview;
            // The two lines may arrive in separate chunks around a poll.
            // Publish the URL only with the matching successful build step.
            if (said.steps) {
              steps = JSON.stringify(said.steps);
              if (pendingPreview && said.steps.some(s =>
                s.id === pendingPreview.id && s.kind === "build" && s.state === "ok")) {
                preview = pendingPreview;
                pendingPreview = null;
              }
            }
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
    let progress;
    try {
      // Lambda may deliver the same event twice. Only one gets the job.
      progress = (await change(build, { state: { S: "running" } }, "queued")).Attributes;
    } catch (e) {
      if (e.name === "ConditionalCheckFailedException") return;
      throw e;
    }
    let row;
    let saved = false;
    try {
      row = await get(id(build) + ":job");
      const prepared = gunzipSync(row.payload.B);
      const ending = await run(build, prepared, await readNexusKey(), remaining, progress);
      // Cancellation can arrive during one-page generation, after the
      // last progress update. Do not persist that late answer.
      if (ending.cancelled || (await get(id(build)))?.cancel?.BOOL) {
        await finish(build, "cancelled");
        return;
      }
      const reply = await store(row.scope.S, JSON.parse(prepared), ending, Number(row.expires.N));
      if (reply.result) {
        saved = true;
        await finish(build, "done", { result: JSON.stringify(reply.result) });
      } else {
        await finish(build, "failed", {
          message: reply.error || STOPPED,
        });
      }
    } catch (e) {
      console.error("Build failed", e.name);
      await finish(build, "failed", { message: STOPPED }).catch(() => {});
    } finally {
      if (!saved) await refundDemo(progress?.scope?.S || row?.scope?.S, progress?.reservation?.S);
      await releaseBuildSlot(row ? JSON.parse(row.slot.S) : null);
    }
  }

  return { TASK, ROUTE, start, show, work, expire, reserveDemo, refundDemo };
};
