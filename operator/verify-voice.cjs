"use strict";
// Local checks for hosted voice: limits counted before any sound is sent, a
// missing key, a closed app, the byte limit and the ElevenLabs request shape.
// No network, no key and no AWS account.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const voice = require("./voice.js");

const token = "a".repeat(64);
const mark = "b".repeat(64);

class FakeTransact {
  constructor(input) {
    this.input = input;
  }
}

function memorySend() {
  const rows = new Map();
  return {
    rows,
    async send(command) {
      const items = command.input.TransactItems;
      const reasons = [];
      let failed = false;
      for (const { Update } of items) {
        const id = Update.Key.id.S;
        const limit = Number(Update.ExpressionAttributeValues[":limit"].N);
        if ((rows.get(id) || 0) >= limit) {
          reasons.push({ Code: "ConditionalCheckFailed" });
          failed = true;
        } else reasons.push({ Code: "None" });
      }
      if (failed) {
        const error = new Error("cancel");
        error.name = "TransactionCanceledException";
        error.CancellationReasons = reasons;
        throw error;
      }
      for (const { Update } of items) {
        const id = Update.Key.id.S;
        rows.set(id, (rows.get(id) || 0) + 1);
      }
    },
  };
}

function event(path, body, extra = {}) {
  return {
    rawPath: path,
    headers: { origin: "https://app.untl.fyi", "content-type": "audio/webm;codecs=opus" },
    isBase64Encoded: true,
    body: Buffer.from(body).toString("base64"),
    ...extra,
  };
}

function deps(over = {}) {
  const calls = { transcribe: 0, reserve: 0, begin: 0, readKey: 0 };
  const base = {
    readKey: async () => {
      calls.readKey++;
      return "test-key";
    },
    reserve: async () => {
      calls.reserve++;
      return null;
    },
    transcribe: async () => {
      calls.transcribe++;
      return { text: "hello", language: "eng", ms: 12 };
    },
    begin: async () => {
      calls.begin++;
      return { ok: true, result: { appId: "1".repeat(64), workspace: mark, demo: true } };
    },
    owner: async (session) =>
      session === "session-token" ? { mark, demo: false } : null,
    now: () => Date.UTC(2026, 11, 18, 10, 0, 0),
  };
  return { calls, deps: { ...base, ...over } };
}

test("limits: demo 60 a day, account 200 a day, site 1000 a day, 10 per 10 seconds", async () => {
  const send = memorySend();
  const base = Date.UTC(2026, 11, 18, 10, 0, 0);
  const reserve = (m, demo, now) =>
    voice.reserveVoice(send, "T", FakeTransact, m, demo, now);
  for (let i = 0; i < voice.DAILY_DEMO; i++)
    assert.equal(await reserve(mark, true, base + i * 10_000), null);
  assert.equal(await reserve(mark, true, base + 600_000), "workspace");
  // The site counter is not charged by a refused clip.
  assert.equal(send.rows.get("voiceday:2026-12-18"), voice.DAILY_DEMO);
  const account = "c".repeat(64);
  for (let i = 0; i < voice.DAILY_ACCOUNT; i++)
    assert.equal(await reserve(account, false, base + i * 10_000), null);
  assert.equal(await reserve(account, false, base + 200 * 10_000), "workspace");
  // The site limit is shared across workspaces.
  const site = memorySend();
  for (let i = 0; i < voice.DAILY_SITE; i++) {
    const m = (i + 1).toString(16).padStart(64, "0");
    assert.equal(
      await voice.reserveVoice(site, "T", FakeTransact, m, false, base + i * 10_000),
      null,
    );
  }
  assert.equal(
    await voice.reserveVoice(
      site,
      "T",
      FakeTransact,
      "f".repeat(64),
      false,
      base + voice.DAILY_SITE * 10_000,
    ),
    "day",
  );
  // Ten clips in ten seconds, site-wide.
  const burst = memorySend();
  for (let i = 0; i < voice.BURST_LIMIT; i++) {
    const m = (i + 1).toString(16).padStart(64, "0");
    assert.equal(
      await voice.reserveVoice(burst, "T", FakeTransact, m, false, base),
      null,
    );
  }
  assert.equal(
    await voice.reserveVoice(burst, "T", FakeTransact, "f".repeat(64), false, base),
    "burst",
  );
  assert.equal(burst.rows.get("voiceday:2026-12-18"), voice.BURST_LIMIT);
});

test("the daily limit stops before the provider call", async () => {
  const send = memorySend();
  let now = Date.UTC(2026, 11, 18, 10, 0, 0);
  const { calls, deps: d } = deps({
    reserve: (m, demo, at) => voice.reserveVoice(send, "T", FakeTransact, m, demo, at),
    now: () => now,
  });
  for (let i = 0; i < voice.DAILY_DEMO; i++) {
    const out = await voice.handle(event("/api/voice/" + token, [1, 2, 3]), "app.untl.fyi", d);
    assert.equal(out.statusCode, 200, out.body);
    now += 10_000;
  }
  const blocked = await voice.handle(event("/api/voice/" + token, [1, 2, 3]), "app.untl.fyi", d);
  assert.equal(blocked.statusCode, 429);
  assert.equal(JSON.parse(blocked.body).code, "voice_limit_workspace");
  assert.equal(calls.transcribe, voice.DAILY_DEMO, "a refused clip must not reach the provider");
});

test("missing key, closed app, wrong token, byte limit and sign-in stop before the provider", async () => {
  // Missing key: 503, no reservation and no provider call.
  {
    const { calls, deps: d } = deps({ readKey: async () => "" });
    const out = await voice.handle(event("/api/voice/" + token, [1, 2, 3]), "app.untl.fyi", d);
    assert.equal(out.statusCode, 503);
    assert.equal(JSON.parse(out.body).error, "Voice is not available on this server.");
    assert.deepEqual([calls.reserve, calls.transcribe], [0, 0]);
  }
  // Closed app or wrong token: refused by the runtime before the key or provider.
  {
    const { calls, deps: d } = deps({
      begin: async () => ({ ok: false, status: 410, error: "This app has closed." }),
    });
    const out = await voice.handle(event("/api/voice/" + token, [1, 2, 3]), "app.untl.fyi", d);
    assert.equal(out.statusCode, 410);
    assert.deepEqual([calls.readKey, calls.reserve, calls.transcribe], [0, 0, 0]);
  }
  // Byte limit: 1,500,000 is allowed, one more is refused.
  {
    const { calls, deps: d } = deps();
    const big = await voice.handle(
      event("/api/voice/" + token, Buffer.alloc(voice.MAX_BYTES + 1)),
      "app.untl.fyi",
      d,
    );
    assert.equal(big.statusCode, 413);
    assert.deepEqual([calls.reserve, calls.transcribe], [0, 0]);
    const ok = await voice.handle(
      event("/api/voice/" + token, Buffer.alloc(voice.MAX_BYTES)),
      "app.untl.fyi",
      d,
    );
    assert.equal(ok.statusCode, 200);
    assert.equal(calls.transcribe, 1);
  }
  // Owner route needs the session.
  {
    const { calls, deps: d } = deps();
    const out = await voice.handle(event("/api/voice", [1, 2, 3]), "app.untl.fyi", d);
    assert.equal(out.statusCode, 401);
    assert.deepEqual([calls.reserve, calls.transcribe], [0, 0]);
    const ok = await voice.handle(
      event("/api/voice", [1, 2, 3], { cookies: ["__Host-untl_session=session-token"] }),
      "app.untl.fyi",
      d,
    );
    assert.equal(ok.statusCode, 200);
    assert.deepEqual(JSON.parse(ok.body), { text: "hello", language: "eng", ms: 12 });
  }
  // Wrong type and cross-origin requests are refused.
  {
    const { deps: d } = deps();
    const wrong = await voice.handle(
      event("/api/voice/" + token, [1, 2, 3], { headers: { "content-type": "text/plain" } }),
      "app.untl.fyi",
      d,
    );
    assert.equal(wrong.statusCode, 415);
    const cross = await voice.handle(
      event("/api/voice/" + token, [1, 2, 3], { headers: { origin: "https://evil.example" } }),
      "app.untl.fyi",
      d,
    );
    assert.equal(cross.statusCode, 403);
  }
});

test("text is cut at 2,000 characters and empty speech is refused", async () => {
  {
    const { deps: d } = deps({
      transcribe: async () => ({ text: "a".repeat(2500), language: "tam", ms: 5 }),
    });
    const out = await voice.handle(event("/api/voice/" + token, [1, 2, 3]), "app.untl.fyi", d);
    assert.equal(out.statusCode, 200);
    assert.equal(Array.from(JSON.parse(out.body).text).length, 2000);
  }
  {
    const { deps: d } = deps({
      transcribe: async () => ({ text: "   ", language: "eng", ms: 5 }),
    });
    const out = await voice.handle(event("/api/voice/" + token, [1, 2, 3]), "app.untl.fyi", d);
    assert.equal(out.statusCode, 400);
    assert.equal(JSON.parse(out.body).error, "I could not hear any words. Try again.");
  }
});

test("the provider request is scribe_v3 multipart with the key in xi-api-key", async () => {
  let seen = null;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen = { headers: req.headers, body: Buffer.concat(chunks) };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ text: " வணக்கம் ", language_code: "tam", language_probability: 0.9 }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const port = server.address().port;
    const reply = await voice.transcribe(
      "test-key",
      Buffer.from([1, 2, 3]),
      "audio/webm",
      `http://127.0.0.1:${port}/v1/speech-to-text`,
    );
    assert.equal(reply.text, " வணக்கம் ");
    assert.equal(reply.language, "tam");
    assert.ok(reply.ms >= 0);
    assert.equal(seen.headers["xi-api-key"], "test-key");
    assert.match(seen.headers["content-type"], /^multipart\/form-data; boundary=/);
    const body = seen.body.toString("latin1");
    assert.ok(body.includes('name="model_id"\r\n\r\nscribe_v3'));
    assert.ok(body.includes('name="timestamps_granularity"\r\n\r\nnone'));
    assert.ok(body.includes('name="file"; filename="clip.webm"'));
    assert.ok(body.includes("Content-Type: audio/webm"));
  } finally {
    server.close();
  }
});
