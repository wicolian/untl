import assert from "node:assert/strict";
import test from "node:test";
import {
  buildUsedNexus,
  checkTimeoutFailure,
  decideCheck,
  failureFor,
  fixedLine,
  isFrameReady,
  isUntlError,
  MAX_CHECK_MESSAGE,
  pickBetter,
  readCheckResult,
  shouldReportRejection,
  UNTL_ERROR_FLAG,
  type AutoPhase,
} from "../src/appcheck";

test("check messages are limited, cleaned and only accepted in the expected shape", () => {
  const long = readCheckResult({
    ok: false,
    problem: "error",
    kind: "TypeError",
    message: "x\u0000 is " + "long ".repeat(100),
    line: 12,
  });
  assert.ok(long && !long.ok);
  assert.equal(long.failure.problem, "error");
  assert.ok(long.failure.message.length <= MAX_CHECK_MESSAGE);
  assert.ok(!/[\u0000-\u001f]/.test(long.failure.message));
  assert.ok(long.failure.info.startsWith("TypeError near line 12 of the document"));
  assert.ok(long.failure.info.length < 300);
  assert.deepEqual(readCheckResult({ ok: true }), { ok: true });
  for (const bad of [
    null,
    "ok",
    [],
    { ok: false },
    { ok: false, problem: "script" },
    { ok: "yes" },
    { error: "TypeError" },
  ])
    assert.equal(readCheckResult(bad), null);
});

test("line numbers are shifted to the app document and overflow carries its width", () => {
  const error = readCheckResult(
    { ok: false, problem: "error", message: "boom", line: 10 },
    4,
  );
  assert.ok(error && !error.ok);
  assert.match(error.failure.info, /near line 6 of the document/);
  const overflow = readCheckResult({
    ok: false,
    problem: "overflow",
    width: 520,
    viewport: 390,
  });
  assert.ok(overflow && !overflow.ok);
  assert.match(overflow.failure.info, /520 px wide at a 390 px phone width/);
  const empty = readCheckResult({ ok: false, problem: "empty" });
  assert.ok(empty && !empty.ok);
  assert.equal(empty.failure.problem, "empty");
});

test("oversized messages are bounded before cleanup and a hung frame has a plain failure", () => {
  const huge = readCheckResult({
    ok: false,
    problem: "error",
    message: "x \u0000".repeat(100000),
  });
  assert.ok(huge && !huge.ok);
  assert.ok(huge.failure.message.length <= MAX_CHECK_MESSAGE);
  assert.ok(huge.failure.info.length < 300);
  const timeout = checkTimeoutFailure();
  assert.equal(timeout.problem, "error");
  assert.match(timeout.info, /did not finish loading within 5 seconds/);
  assert.equal(
    decideCheck(
      {
        phase: "checking",
        token: "a".repeat(64),
        versionId: "v1",
        viaNexus: true,
      },
      "v1",
      { ok: false, failure: timeout },
    ),
    "repair",
  );
});

test("a message from another frame is not accepted", () => {
  const frame = { name: "our frame" };
  const other = { name: "another frame" };
  assert.equal(
    isFrameReady({ source: frame, origin: "null", data: "untl:ready" }, frame),
    true,
  );
  assert.equal(
    isFrameReady({ source: other, origin: "null", data: "untl:ready" }, frame),
    false,
  );
  assert.equal(
    isFrameReady({ source: frame, origin: "https://evil.test", data: "untl:ready" }, frame),
    false,
  );
  assert.equal(
    isFrameReady({ source: frame, origin: "null", data: "untl:check" }, frame),
    false,
  );
  assert.equal(
    isFrameReady({ source: frame, origin: "null", data: "untl:ready" }, null),
    false,
  );
});

test("only the first failure starts one repair and a second failure never loops", () => {
  const failure = failureFor({
    problem: "error",
    message: "x is not defined",
    kind: "ReferenceError",
    line: 4,
  });
  const checking: AutoPhase = {
    phase: "checking",
    token: "a".repeat(64),
    versionId: "v1",
    viaNexus: true,
  };
  assert.equal(decideCheck(checking, "v1", { ok: true }), "pass");
  assert.equal(decideCheck(checking, "v1", { ok: false, failure }), "repair");
  assert.equal(decideCheck(checking, "v2", { ok: false, failure }), "ignore");
  assert.equal(
    decideCheck(
      { phase: "checking", token: "", versionId: "v1", viaNexus: true },
      "v1",
      { ok: false, failure },
    ),
    "still-fails",
  );
  const fixing: AutoPhase = { phase: "fixing", versionId: "v2" };
  assert.equal(decideCheck(fixing, "v2", { ok: false, failure }), "still-fails");
  assert.equal(decideCheck(fixing, "v2", { ok: true }), "pass");
  assert.equal(decideCheck({ phase: "idle" }, "v1", { ok: false, failure }), "ignore");
});

test("unhandled rejections are reported only during the check and never for Untl bridge errors", () => {
  const appError = new Error("The app failed");
  assert.equal(shouldReportRejection(false, appError), false);
  assert.equal(shouldReportRejection(true, appError), true);
  const bridge = Object.assign(new Error("Launch to run this server action."), {
    [UNTL_ERROR_FLAG]: true,
  });
  assert.equal(isUntlError(bridge), true);
  assert.equal(isUntlError(appError), false);
  assert.equal(isUntlError("plain reason"), false);
  assert.equal(shouldReportRejection(true, bridge), false);
  assert.equal(shouldReportRejection(false, bridge), false);
});

test("an automatic fix runs only when the build itself used Nexus Auto", () => {
  const failure = failureFor({ problem: "error", message: "boom", line: 2 });
  assert.equal(buildUsedNexus({ receiptSource: "nexus", enabled: true, provider: "fireworks" }), true);
  assert.equal(buildUsedNexus({ receiptSource: "byok", enabled: true, provider: "nexus" }), false);
  assert.equal(buildUsedNexus({ enabled: true, provider: "fireworks" }), false);
  assert.equal(buildUsedNexus({ enabled: true, provider: "nexus" }), true);
  assert.equal(
    buildUsedNexus({ enabled: true, provider: "fireworks", nexusRequest: true }),
    true,
  );
  assert.equal(buildUsedNexus({ enabled: false, provider: "nexus" }), false);
  assert.equal(
    decideCheck(
      {
        phase: "checking",
        token: "a".repeat(64),
        versionId: "v1",
        viaNexus: false,
      },
      "v1",
      { ok: false, failure },
    ),
    "still-fails",
  );
});

test("the better version keeps the less serious failure and ties keep the first", () => {
  const error = failureFor({ problem: "error", message: "boom", line: 2 });
  const overflow = failureFor({ problem: "overflow", width: 500 });
  const empty = failureFor({ problem: "empty" });
  assert.equal(pickBetter(error, overflow), "second");
  assert.equal(pickBetter(empty, overflow), "second");
  assert.equal(pickBetter(overflow, empty), "first");
  assert.equal(pickBetter(overflow, error), "first");
  assert.equal(pickBetter(error, error), "first");
  assert.equal(
    fixedLine(error, "Nexus"),
    "Nexus fixed a script error: boom.",
  );
  assert.equal(
    fixedLine(overflow, "Nexus"),
    "Nexus fixed sideways scrolling on a phone.",
  );
});
