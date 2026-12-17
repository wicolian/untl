"use strict";
// Hosted voice input: ElevenLabs scribe_v3 turns sound into text.
// The sound and the text are never stored or logged.
const http = require("node:http");
const https = require("node:https");
const { randomBytes } = require("node:crypto");

const ENDPOINT = "https://api.elevenlabs.io/v1/speech-to-text";
const MAX_BYTES = 1_500_000;
const MAX_TEXT = 2000;
const TIMEOUT_MS = 15000;
const DAILY_DEMO = 60;
const DAILY_ACCOUNT = 200;
const DAILY_SITE = 1000;
const BURST_LIMIT = 10;
const BURST_SECONDS = 10;
const FAILED = "Voice could not turn that into text. Try again in a moment.";
const TYPES = {
  "audio/webm": true,
  "audio/mp4": true,
  "audio/ogg": true,
  "audio/mpeg": true,
  "audio/wav": true,
};
const headers = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};
const error = (statusCode, message, code) => ({
  statusCode,
  headers,
  body: JSON.stringify(code ? { error: message, code } : { error: message }),
});
const valid = (s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);

function allowedType(value) {
  if (typeof value !== "string" || value.length > 120 || /[\x00-\x1f\x7f]/.test(value))
    return "";
  const base = value.split(";")[0].trim().toLowerCase();
  return TYPES[base] ? base : "";
}

function cleanText(value) {
  const text = Array.from(String(value || "").trim()).slice(0, MAX_TEXT).join("");
  return text.trimEnd();
}

// One attempt, 15 second timeout, no redirect.
function transcribe(key, bytes, contentType, endpoint = ENDPOINT) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const boundary = "untl" + randomBytes(16).toString("hex");
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="model_id"\r\n\r\nscribe_v3\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="timestamps_granularity"\r\n\r\nnone\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="clip.webm"\r\nContent-Type: ${contentType}\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const body = Buffer.concat([head, bytes, tail]);
    const url = new URL(endpoint);
    const request = (url.protocol === "http:" ? http : https).request(
      {
        hostname: url.hostname,
        port: url.port || undefined,
        path: url.pathname + url.search,
        method: "POST",
        headers: {
          "xi-api-key": key,
          "content-type": "multipart/form-data; boundary=" + boundary,
          "content-length": body.length,
        },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          if (response.statusCode < 200 || response.statusCode >= 300)
            return reject(Error(FAILED));
          let reply;
          try {
            reply = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            return reject(Error(FAILED));
          }
          resolve({
            text: typeof reply.text === "string" ? reply.text : "",
            language:
              typeof reply.language_code === "string" ? reply.language_code.trim() : "",
            ms: Date.now() - started,
          });
        });
        response.on("error", () => reject(Error(FAILED)));
      },
    );
    request.setTimeout(TIMEOUT_MS, () => request.destroy(Error(FAILED)));
    request.on("error", () => reject(Error(FAILED)));
    request.end(body);
  });
}

// Reserve one clip before any sound is sent: site burst, per-workspace day and
// site day, in one conditional transaction. Returns null or the limit hit.
async function reserveVoice(db, TableName, Transact, mark, demo, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const midnight = Date.UTC(
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)) - 1,
    Number(day.slice(8, 10)) + 1,
  );
  const burst = Math.floor(now / (BURST_SECONDS * 1000));
  const items = [];
  const labels = [];
  items.push({
    Update: {
      TableName,
      Key: { id: { S: "voiceburst:" + burst } },
      UpdateExpression: "SET purgeAt = :ttl ADD attempts :one",
      ConditionExpression: "attribute_not_exists(attempts) OR attempts < :limit",
      ExpressionAttributeValues: {
        ":one": { N: "1" },
        ":limit": { N: String(BURST_LIMIT) },
        ":ttl": { N: String(burst * BURST_SECONDS + 60) },
      },
    },
  });
  labels.push("burst");
  if (valid(mark)) {
    items.push({
      Update: {
        TableName,
        Key: { id: { S: "voicews:" + mark + ":" + day } },
        UpdateExpression: "SET purgeAt = :ttl ADD attempts :one",
        ConditionExpression: "attribute_not_exists(attempts) OR attempts < :limit",
        ExpressionAttributeValues: {
          ":one": { N: "1" },
          ":limit": { N: String(demo ? DAILY_DEMO : DAILY_ACCOUNT) },
          ":ttl": { N: String(Math.floor(midnight / 1000) + 2 * 86400) },
        },
      },
    });
    labels.push("workspace");
  }
  items.push({
    Update: {
      TableName,
      Key: { id: { S: "voiceday:" + day } },
      UpdateExpression: "SET purgeAt = :ttl ADD attempts :one",
      ConditionExpression: "attribute_not_exists(attempts) OR attempts < :limit",
      ExpressionAttributeValues: {
        ":one": { N: "1" },
        ":limit": { N: String(DAILY_SITE) },
        ":ttl": { N: String(Math.floor(midnight / 1000) + 2 * 86400) },
      },
    },
  });
  labels.push("day");
  for (let attempt = 0; ; attempt++) {
    try {
      await db.send(new Transact({ TransactItems: items }));
      return null;
    } catch (e) {
      if (e.name === "TransactionCanceledException") {
        const reasons = e.CancellationReasons || [];
        const hit = labels.find(
          (label, i) => reasons[i]?.Code === "ConditionalCheckFailed" && label,
        );
        if (hit) return hit;
        if (attempt < 3 && reasons.some((r) => r?.Code === "TransactionConflict")) {
          await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
          continue;
        }
      }
      throw e;
    }
  }
}

async function handle(event, host, deps) {
  const h = event.headers || {};
  if (h.origin && h.origin !== "https://" + host)
    return error(403, "Use this address.");
  if (!h.origin && h["sec-fetch-site"] && !["none", "same-origin"].includes(h["sec-fetch-site"]))
    return error(403, "Use this address.");
  const route = event.rawPath || "";
  const guest = /^\/api\/voice\/([0-9a-f]{64})$/.exec(route);
  let mark = null,
    demo = false;
  if (guest) {
    let begin;
    try {
      begin = await deps.begin(guest[1]);
    } catch {
      return error(503, "Could not start voice. Try again in a moment.");
    }
    if (!begin?.ok)
      return error(begin?.status || 410, begin?.error || "This link or run has closed.");
    mark = typeof begin.result?.workspace === "string" ? begin.result.workspace : null;
    demo = begin.result?.demo === true;
  } else if (route === "/api/voice") {
    const cookies = (event.cookies || []).join("; ").split(/; */);
    const session = cookies
      .find((x) => x.startsWith("__Host-untl_session="))
      ?.slice("__Host-untl_session=".length);
    const scope = await deps.owner(session);
    if (!scope) return error(401, "Sign in to continue.");
    mark = scope.mark;
    demo = scope.demo === true;
  } else {
    return error(404, "Unknown route.");
  }
  const key = await deps.readKey();
  if (!key) return error(503, "Voice is not available on this server.");
  const type = allowedType(h["content-type"] || "");
  if (!type)
    return error(415, "Send a voice recording (webm, mp4, ogg, mp3 or wav).");
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || "", "base64")
    : Buffer.from(event.body || "", "latin1");
  if (raw.length > MAX_BYTES)
    return error(413, "That recording is too long. Try a shorter clip.");
  if (raw.length === 0) return error(400, "I could not hear any words. Try again.");
  const blocked = await deps.reserve(mark, demo, deps.now());
  if (blocked === "burst")
    return error(429, "Voice is busy. Try again in a few seconds.", "voice_rate");
  if (blocked === "workspace")
    return error(
      429,
      demo
        ? "This demo has used its voice clips for today."
        : "You have used today's voice clips. Try again tomorrow.",
      "voice_limit_workspace",
    );
  if (blocked === "day")
    return error(
      429,
      "Voice has reached today's site limit. Try again tomorrow.",
      "voice_limit_day",
    );
  if (blocked)
    return error(503, "Voice is not available right now. Try again in a moment.");
  let reply;
  try {
    reply = await deps.transcribe(key, raw, type);
  } catch {
    return error(502, FAILED);
  }
  const text = cleanText(reply.text);
  if (!text) return error(400, "I could not hear any words. Try again.");
  return {
    statusCode: 200,
    headers,
    body: JSON.stringify({ text, language: reply.language || "", ms: reply.ms || 0 }),
  };
}

module.exports = {
  ENDPOINT,
  MAX_BYTES,
  MAX_TEXT,
  DAILY_DEMO,
  DAILY_ACCOUNT,
  DAILY_SITE,
  BURST_LIMIT,
  allowedType,
  cleanText,
  transcribe,
  reserveVoice,
  handle,
};
