"use strict";
// The anonymous builder on app.untl.fyi: a visitor types a prompt and sees a
// draft before signing up. It reuses the demo workspace machinery (a demo:
// scope, 24-hour expiry, the demo AI allowance) with stricter entry limits
// and no publishing or outside sources. To keep the draft they sign up in the
// same browser, and the operator moves it into their new workspace.

const TTL_SECONDS = 86400;
const IP_LIMIT = 3;
const IP_WINDOW_SECONDS = 3600;
const GLOBAL_LIMIT = 60;
const GLOBAL_WINDOW_SECONDS = 86400;

// POST /api/try on app.untl.fyi starts one sandbox workspace.
function tryStart(host, method, route) {
  return host === "app.untl.fyi" && method === "POST" && route === "/api/try";
}

// Sandbox workspaces share the demo: scope prefix so the demo caps apply.
function isSandboxScope(scope) {
  return typeof scope === "string" && scope.startsWith("demo:");
}

// Routes an anonymous sandbox may not use. Publishing is any write under
// /api/apps; connecting sources is any outside integration.
const CONNECT = [
  /^\/api\/connections(?:\/|$)/,
  /^\/api\/oauth(?:\/|$)/,
  /^\/api\/slack(?:\/|$)/,
  /^\/api\/github(?:\/|$)/,
  /^\/api\/crm(?:\/|$)/,
  /^\/api\/connect(?:\/|$)/,
  /^\/api\/connected(?:\/|$)/,
  /^\/api\/warehouses(?:\/|$)/,
  /^\/api\/hands\//,
  /^\/api\/inbound(?:\/|$)/,
  /^\/api\/products(?:\/|$)/,
  /^\/api\/agent(?:\/|$)/,
  /^\/api\/members(?:\/|$)/,
  /^\/api\/invites(?:\/|$)/,
  /^\/api\/workspaces(?:\/|$)/,
  /^\/api\/billing(?:\/|$)/,
  /^\/api\/sso(?:\/|$)/,
  /^\/api\/brand(?:\/|$)/,
  /^\/api\/site(?:\/|$)/,
  /^\/api\/referral(?:\/|$)/,
  /^\/api\/market(?:\/|$)/,
  /^\/api\/standins(?:\/|$)/,
];

// The only writes an anonymous sandbox may make: build and edit drafts, the
// AI helpers the builder calls, and signing in or out. Any other write
// (shared links, reminders, outside sources, agent jobs, GitHub) needs an
// account, so a new route stays closed until it is listed here.
const BUILD_WRITES = [
  /^\/api\/(?:try|signup|login|logout)$/,
  /^\/api\/projects$/,
  /^\/api\/projects\/[^/]+\/(?:versions|restore|files)$/,
  /^\/api\/builds(?:\/ask|\/sample)?$/,
  /^\/api\/builds\/[^/]+\/cancel$/,
  // Studio builds through AG-UI: start a run and stop it. Following its events
  // is a GET, which is always allowed.
  /^\/api\/agui\/run$/,
  /^\/api\/agui\/runs\/[0-9a-f]{64}\/cancel$/,
  /^\/api\/builder\/(?:intent|plan)$/,
  /^\/api\/templates\/(?:starter|import)$/,
  /^\/api\/(?:plan|guide|generate|datasets)$/,
  /^\/api\/datasets\/[^/]+\/remove$/,
  /^\/api\/(?:steps|assist)\/preview$/,
  /^\/api\/skills$/,
  /^\/api\/skills\/[^/]+\/remove$/,
  /^\/api\/map\/(?:layout|rename)$/,
  /^\/api\/workspace\/job$/,
];

function blocked(method, route) {
  const path = String(route || "").split("?")[0];
  if ((path === "/api/apps" || path.startsWith("/api/apps/")) && method !== "GET") {
    return {
      code: "ACCOUNT_REQUIRED",
      message: "Create a free account to publish this app.",
    };
  }
  if (
    CONNECT.some((rx) => rx.test(path)) ||
    (method !== "GET" && !BUILD_WRITES.some((rx) => rx.test(path)))
  ) {
    return {
      code: "ACCOUNT_REQUIRED",
      message: "Create a free account to connect sources.",
    };
  }
  return null;
}

// A signup request carries the anonymous session only when it comes from the
// same browser. The session row's scope is the sandbox workspace to adopt from.
function adoptable(host, sid) {
  return (
    host === "app.untl.fyi" &&
    !!sid &&
    isSandboxScope(sid.scope && sid.scope.S)
  );
}

module.exports = {
  TTL_SECONDS,
  IP_LIMIT,
  IP_WINDOW_SECONDS,
  GLOBAL_LIMIT,
  GLOBAL_WINDOW_SECONDS,
  tryStart,
  isSandboxScope,
  blocked,
  adoptable,
};
