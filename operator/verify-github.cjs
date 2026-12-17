"use strict";
// Local checks for GitHub webhooks: a bad or missing signature is refused
// before the body is read, events Untl does not act on are accepted and
// dropped, and a queued task names one account workspace. No network.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { readHook, validTask } = require("./github.js");

const secret = "hook-secret";
const sign = (raw, key = secret) => "sha256=" + createHmac("sha256", key).update(raw).digest("hex");
const pull = Buffer.from(JSON.stringify({ installation: { id: 42 }, repository: { full_name: "wicolian/untl-playground" } }));

test("only a signed pull request or issue event names a target", () => {
  const ok = readHook(pull, { "x-hub-signature-256": sign(pull), "x-github-event": "pull_request" }, secret);
  assert.deepEqual(ok, { status: 202, target: { installation: 42, repo: "wicolian/untl-playground" } });
  assert.equal(readHook(pull, { "x-hub-signature-256": sign(pull, "other"), "x-github-event": "pull_request" }, secret).status, 401);
  assert.equal(readHook(pull, { "x-github-event": "pull_request" }, secret).status, 401);
  assert.equal(readHook(pull, { "x-hub-signature-256": sign(pull) }, "").status, 401);
  const tampered = Buffer.from(pull.toString().replace("42", "43"));
  assert.equal(readHook(tampered, { "x-hub-signature-256": sign(pull), "x-github-event": "pull_request" }, secret).status, 401);
  assert.deepEqual(readHook(pull, { "x-hub-signature-256": sign(pull), "x-github-event": "push" }, secret), { status: 202, target: null });
  const odd = Buffer.from(JSON.stringify({ installation: { id: 42 }, repository: { full_name: "../../x" } }));
  assert.deepEqual(readHook(odd, { "x-hub-signature-256": sign(odd), "x-github-event": "issues" }, secret), { status: 202, target: null });
});

test("a queued task names one account workspace and one repository", () => {
  const scope = "account:" + "a".repeat(64);
  assert.equal(validTask({ scope, installation: 42, repo: "o/r" }), true);
  assert.equal(validTask({ scope: "demo:" + "a".repeat(64), installation: 42, repo: "o/r" }), false);
  assert.equal(validTask({ scope, installation: "42", repo: "o/r" }), false);
  assert.equal(validTask({ scope, installation: 42, repo: "https://evil.example/o/r" }), false);
});
