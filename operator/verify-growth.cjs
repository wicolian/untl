"use strict";
// Local checks for the anonymous builder rules (sandbox.js): a preview starts
// only on app.untl.fyi, cannot publish or connect sources, and its draft is
// adopted only by a signup carrying the same browser's sandbox session.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const sandbox = require("./sandbox.js");

test("an anonymous preview starts only on app.untl.fyi with a 24 hour cap", () => {
  assert.equal(sandbox.tryStart("app.untl.fyi", "POST", "/api/try"), true);
  assert.equal(sandbox.tryStart("demo.untl.fyi", "POST", "/api/try"), false);
  assert.equal(sandbox.tryStart("app.untl.fyi", "GET", "/api/try"), false);
  assert.equal(sandbox.TTL_SECONDS, 86400);
  assert.ok(sandbox.IP_LIMIT > 0 && sandbox.IP_LIMIT <= 5);
  assert.ok(sandbox.GLOBAL_LIMIT > sandbox.IP_LIMIT);
  assert.equal(sandbox.isSandboxScope("demo:" + "a".repeat(64)), true);
  assert.equal(sandbox.isSandboxScope("account:" + "a".repeat(64)), false);
});

test("an anonymous preview cannot publish an app or connect an outside source", () => {
  for (const [method, route] of [
    ["POST", "/api/apps"],
    ["POST", "/api/apps/" + "a".repeat(64) + "/deadline"],
    ["POST", "/api/apps/" + "a".repeat(64) + "/domain"],
    ["POST", "/api/apps/" + "a".repeat(64) + "/close"],
  ]) {
    const refused = sandbox.blocked(method, route);
    assert.ok(refused, method + " " + route);
    assert.equal(refused.code, "ACCOUNT_REQUIRED");
    assert.match(refused.message, /publish/);
  }
  for (const route of [
    "/api/connections",
    "/api/connections/github/install",
    "/api/oauth/google/start",
    "/api/slack/pair",
    "/api/crm",
    "/api/connect",
    "/api/connected/slack/channels",
    "/api/warehouses",
    "/api/members/invite",
    "/api/billing",
    // Writes outside the builder: outside sources, shared links and their
    // reminder emails, agent jobs and GitHub pushes.
    "/api/sources/openapi",
    "/api/sources/mcp/preview",
    "/api/sources",
    "/api/import",
    "/api/runs",
    "/api/runs/" + "a".repeat(64) + "/reminders/send",
    "/api/agent-jobs",
    "/api/projects/" + "a".repeat(64) + "/github/repo",
    "/api/map/link/preview",
  ]) {
    const refused = sandbox.blocked("POST", route);
    assert.ok(refused, route);
    assert.equal(refused.code, "ACCOUNT_REQUIRED");
    assert.match(refused.message, /connect sources/);
  }
  // Building and previewing stay open.
  for (const [method, route] of [
    ["POST", "/api/builds"],
    ["POST", "/api/builder/plan"],
    ["POST", "/api/projects"],
    ["POST", "/api/projects/" + "a".repeat(64) + "/versions"],
    ["POST", "/api/builds/" + "a".repeat(64) + "/cancel"],
    ["POST", "/api/templates/starter"],
    ["POST", "/api/logout"],
    ["GET", "/api/projects"],
    ["GET", "/api/state"],
    ["GET", "/api/context"],
    ["GET", "/api/apps/" + "a".repeat(64)],
  ]) {
    assert.equal(sandbox.blocked(method, route), null, method + " " + route);
  }
});

test("an anonymous preview can start, follow and stop an AG-UI build run", () => {
  // Studio builds only through AG-UI, so these must stay open for the
  // try-before-signup flow; publishing stays closed.
  const run = "a".repeat(64);
  for (const [method, route] of [
    ["POST", "/api/agui/run"],
    ["POST", "/api/agui/runs/" + run + "/cancel"],
    ["GET", "/api/agui/runs/" + run + "/events?after=0"],
  ]) {
    assert.equal(sandbox.blocked(method, route), null, method + " " + route);
  }
  for (const route of [
    "/api/agui/runs/" + run + "/events",
    "/api/agui/runs/not-a-run/cancel",
    "/api/agui",
  ]) {
    assert.ok(sandbox.blocked("POST", route), "POST " + route);
  }
  assert.equal(sandbox.blocked("POST", "/api/apps").code, "ACCOUNT_REQUIRED");
});

test("a draft is adopted only by a signup in the same browser session", () => {
  const sandboxSid = { scope: { S: "demo:" + "b".repeat(64) } };
  const accountSid = { scope: { S: "account:" + "c".repeat(64) } };
  assert.equal(sandbox.adoptable("app.untl.fyi", sandboxSid), true);
  assert.equal(sandbox.adoptable("app.untl.fyi", accountSid), false);
  assert.equal(sandbox.adoptable("app.untl.fyi", null), false);
  assert.equal(sandbox.adoptable("demo.untl.fyi", sandboxSid), false);
});
