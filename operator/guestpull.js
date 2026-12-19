"use strict";
// Prospect data on hosted apps (docs/bring-your-data.md). The guest runtime
// signs the person in, checks the owner's setting and writes the rows; it
// cannot reach outside addresses safely on its own and never holds the
// connection key. So it asks this function, by IAM, to read one source:
// `untl --guest-pull` reads it under the same rules as a self-hosted server
// (public addresses only, no redirects, row, byte and time limits), stamps
// each row with the person's email and seals the credential to that app,
// person and source. No workspace, license or database is opened, and the
// child process gets only the connection key, never this function's AWS
// credentials.
const { execFile } = require("node:child_process");
const path = require("node:path");

const TASK = "untl.guestpull.v1";
const MAX_REQUEST = 1_200_000;
// The guest runtime answers within 10 s, so the fetch gets 7 s.
const TIMEOUT_MS = 7000;
const KEYS = ["op", "app", "email", "source", "body", "sealed", "tables", "table", "field"];

function valid(request) {
  if (!request || typeof request !== "object" || Array.isArray(request)) return false;
  if (Object.keys(request).some((k) => !KEYS.includes(k))) return false;
  if (request.op !== "connect" && request.op !== "refresh") return false;
  for (const k of ["app", "email", "source", "table", "field"])
    if (typeof request[k] !== "string" || !request[k] || request[k].length > 254) return false;
  if (request.op === "refresh" && typeof request.sealed !== "string") return false;
  if (request.op === "connect" && (!request.body || typeof request.body !== "object")) return false;
  return JSON.stringify(request).length <= MAX_REQUEST;
}

module.exports = ({ readConnectorsKey, bin = path.join(__dirname, "untl"), run = execFile } = {}) => {
  async function work(event) {
    const request = event?.request;
    if (!valid(request)) return { ok: false, status: 400, error: "Invalid request." };
    const key = await readConnectorsKey();
    if (!key)
      return {
        ok: false,
        status: 503,
        error: "Connecting your own data is not available right now. Try again later.",
      };
    const env = { UNTL_CONNECTORS_KEY: key, PATH: "/usr/bin:/bin", HOME: "/tmp", LANG: "C.UTF-8" };
    for (const name of ["SSL_CERT_FILE", "SSL_CERT_DIR"]) if (process.env[name]) env[name] = process.env[name];
    const out = await new Promise((resolve) => {
      const child = run(
        bin,
        ["--guest-pull"],
        { cwd: "/tmp", env, maxBuffer: 8 * 1024 * 1024, timeout: TIMEOUT_MS },
        (e, stdout) => {
          if (e) return resolve(null);
          try {
            resolve(JSON.parse(stdout));
          } catch {
            resolve(null);
          }
        },
      );
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify(request));
    });
    if (!out || typeof out !== "object")
      return { ok: false, status: 502, error: "The source could not be read. Try again in a moment." };
    if (typeof out.error === "string") return { ok: false, status: Number(out.status) || 400, error: out.error };
    if (!Array.isArray(out.rows) || typeof out.label !== "string" || typeof out.sealed !== "string")
      return { ok: false, status: 502, error: "The source could not be read. Try again in a moment." };
    return { ok: true, rows: out.rows, label: out.label, sealed: out.sealed };
  }
  return { TASK, work, valid };
};
