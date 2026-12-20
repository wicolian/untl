import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/api";
import { statusFailure } from "../src/mobbinState";

test("a preview workspace sees the sign-up step, not a Mobbin error", () => {
  const refused = new ApiError("Create a free account to connect sources.", 403, "ACCOUNT_REQUIRED");
  assert.deepEqual(statusFailure(refused), { locked: true });
});

test("any other status failure still shows the reload message", () => {
  for (const error of [new ApiError("Server error", 500), new ApiError("Connection lost.", 0), null]) {
    const failure = statusFailure(error);
    assert.equal(failure.locked, false);
    assert.match(failure.locked ? "" : failure.message, /Could not check Mobbin/);
  }
});
