// Explicit integration test. Uses the configured private operator and AWS runtime.
// Slack itself is a recording fake. Never connects to a Slack workspace.
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { createHandlers } from "./src/handlers.js";
import { createBridge } from "./src/bridge.js";
import { ACTIONS } from "./src/blocks.js";
import { readConfig } from "./src/config.js";

if (process.argv[2] !== "--live-aws")
  throw Error("Pass --live-aws to deploy two short-lived synthetic apps.");
const config = readConfig();
config.team ||= "TSYNTHETIC";
config.channel ||= "CSYNTHETIC";
const operator = new URL(process.env.UNTL_SMOKE_OPERATOR);
if (
  operator.protocol !== "https:" &&
  !["localhost", "127.0.0.1"].includes(operator.hostname)
)
  throw Error("Use a private HTTPS operator.");
const base = operator.origin;
const uid = "USIM" + randomBytes(5).toString("hex").toUpperCase(),
  rid = "E" + randomUUID();

let cookie;
async function owner(path, body) {
  const r = await fetch(base + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.headers.get("set-cookie"))
    cookie = r.headers.get("set-cookie").split(";")[0];
  const data = await r.json();
  if (!r.ok)
    throw Error("Operator " + r.status + " " + (data.error || "unknown"));
  return data;
}
const bridge = createBridge(config);
const messages = [],
  links = [];
const handlers = createHandlers({
  bridge,
  config,
  logger: {
    info: () => {},
    warn: (_, d) => console.log("warning", d?.kind, d?.http),
  },
});
const ack = async () => {},
  respond = async (m) => messages.push(m);
const client = {
  chat: {
    postMessage: async (m) => {
      links.push(m);
      return { ts: "1.2" };
    },
    postEphemeral: respond,
    update: respond,
  },
};
const body = { team: { id: config.team }, user: { id: uid } };
const action = (card, id) =>
  card?.blocks
    ?.flatMap((b) => b.elements || [])
    .find((e) => e.action_id === id);
const call = (method, button) =>
  handlers[method]({ ack, body, action: button, respond, client });
await owner("signup", {
  name: "QA",
  email: randomUUID() + "@example.test",
  password: randomBytes(20).toString("hex"),
});

const sku = await owner("datasets", {
  name: "Parts",
  key: "sku",
  fields: ["sku", "qty", "private"],
  rows: [{ sku: "blue", qty: 17, private: "dummy" }],
  provider: "json",
  description: "Inventory",
});
const orders = await owner("datasets", {
  name: "Orders",
  fields: ["sku", "qty"],
  rows: [{ sku: "blue", qty: 5 }],
  provider: "csv",
  description: "Units sold",
});
await owner("edges", {
  fromId: orders.id,
  fromField: "sku",
  toId: sku.id,
  toField: "sku",
  label: "sold",
});
const selection = [sku, orders].map(({ id }) => ({
  id,
  fields: ["sku", "qty"],
}));
const skill = {
  html: '<!doctype html><html><body><button onclick="untl.run({}).then(n=>this.textContent=n)">Read balance</button></body></html>',
  title: "Stock check",
  server:
    "function handle(input,state,data,links){ const balance=data.Parts[0].qty-data.Orders[0].qty;return {state:{balances:[{balance}]},output:balance} }",
};
await owner("skills", skill);
const { code } = await owner("slack/pair", { selection });
await handlers.onCommand({
  command: {
    team_id: config.team,
    user_id: uid,
    channel_id: config.channel,
    text: "link " + code,
  },
  ack,
  respond,
});
assert((await owner("context")).slack.linked);
console.log("Slack pairing via command verified.");
const prompt = 'use skill "Stock check" for 5 minutes';
await handlers.onMention({
  event: {
    user: uid,
    channel: config.channel,
    text: "<@UUNTL> create " + prompt,
    ts: "1.1",
  },
  body: { team_id: config.team, event_id: rid },
  client,
});
const approval = action(messages.at(-1), ACTIONS.approve);
assert(approval, "plan did not return approval button");
assert.equal((await owner("context")).apps.length, 0);
await call("onApprove", approval);
const card = messages.at(-1);
const url = action(card, ACTIONS.open)?.url;
assert(url, "no open button");
assert.equal(links.length, 2);
const close = action(card, ACTIONS.close);
const web = new URL(url);
const path = web.origin + web.pathname.replace("/a/", "/api/share/");
const info = await fetch(path);
const data = await info.json();
const id = data.id;
console.log(
  "AWS guest",
  info.status,
  "link posts to stub:",
  links.length - 1,
  "server",
  data.serverEnabled,
);
assert.equal(data.title, skill.title);
assert.equal(data.serverEnabled, true);
const saved = await owner("apps/" + id);
assert.equal(saved.guestOrigin, web.origin);
{
  assert.equal(data.links.length, 1);
  assert(!JSON.stringify(data).includes("dummy"));
  assert.equal(saved.server, skill.server);
  const r = await fetch(path + "/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input: {}, version: 0 }),
  });
  const res = await r.json();
  assert.equal(res.output, 12);
  console.log(
    "Saved skill on two linked datasets with excluded field. Live AWS output:",
    res.output,
  );
}
await call("onStatus", action(card, ACTIONS.status));
await call("onClose", close);
const revoked = await fetch(path);
const closed = await owner("apps/" + id);
console.log(
  "After close:",
  revoked.status,
  "retained version",
  closed.version,
  "closed",
  !!closed.closedAt,
);
assert.equal(revoked.status, 410);
{
  assert.equal(closed.state.balances[0].balance, 12);
  const follow = await owner("datasets", {
    name: "Balances",
    fields: ["balance"],
    rows: closed.state.balances,
    provider: "json",
    description: "Archived balance",
  });
  const second = await owner("apps", {
    title: "Closeout",
    html: skill.html,
    selection: [{ id: follow.id, fields: ["balance"] }],
    deadline: Date.now() + 7500,
    server:
      "function handle(input,state,data){return {state:{amount:data.Balances[0].balance},output:true}}",
  });
  const guest = second.guestOrigin + "/api/share/" + second.token;
  const r = await fetch(guest + "/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input: {}, version: 0 }),
  });
  const result = await r.json();
  assert.equal(result.state.amount, 12);
  await new Promise((resolve) =>
    setTimeout(resolve, Math.max(0, second.deadline - Date.now() + 300)),
  );
  const expired = await fetch(guest);
  assert.equal(expired.status, 410);
  const doc = await fetch(guest.replace("/api/share/", "/a/"), {
    headers: { Accept: "text/html" },
  });
  assert.equal(doc.status, 410);
  assert.match(doc.headers.get("content-type"), /^text\/html/);
  console.log("Automatic expiry passed for API + HTML.");

  const retired = await owner("apps/" + second.id);
  assert.equal(retired.state.amount, 12);
  assert(retired.closedAt);
  assert(!retired.token);
  console.log(
    "Closed result reused and retained after expiry:",
    retired.state.amount,
  );
}
await owner("slack/unlink", {});
await owner("logout", {});
