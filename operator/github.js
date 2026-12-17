"use strict";
// GitHub webhooks for hosted apps. The signature is checked against the raw
// body before anything in it is read. Only pull request and issue events for
// a named installation and repository go further.
const { createHmac, timingSafeEqual } = require("node:crypto");

const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

function signed(raw, header, secret) {
  if (!secret || typeof header !== "string") return false;
  const want = Buffer.from("sha256=" + createHmac("sha256", secret).update(raw).digest("hex"));
  const sent = Buffer.from(header);
  return sent.length === want.length && timingSafeEqual(sent, want);
}

// { status: 401 } for a bad signature, { status: 202, target: null } for an
// event Untl does not act on, and { status: 202, target } for one it does.
function readHook(raw, headers, secret) {
  if (!signed(raw, headers?.["x-hub-signature-256"], secret)) return { status: 401, target: null };
  const kind = String(headers?.["x-github-event"] || "");
  let body;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    return { status: 400, target: null };
  }
  const installation = body?.installation?.id;
  const repo = body?.repository?.full_name;
  if (!["pull_request", "issues"].includes(kind) || !Number.isSafeInteger(installation) ||
      typeof repo !== "string" || !REPO.test(repo))
    return { status: 202, target: null };
  return { status: 202, target: { installation, repo } };
}

function validTask(task) {
  return /^account:[a-f0-9]{64}$/.test(task?.scope || "") && Number.isSafeInteger(task?.installation) &&
    typeof task?.repo === "string" && REPO.test(task.repo);
}

module.exports = { readHook, validTask };
