"use strict";
// Hosted team workspaces. Each hosted account is its own SQLite database
// (scope `account:<hash(email)>`). A member works in the owner's database
// through operator records:
//
//   invite:<hash(token)>   -> shared scope, invited email (until it expires)
//   sid:<hash(session)>    -> scope; for a member session also own scope,
//                             member flag and role
//   mem:<scope>:<hash(email)> -> member email, role, workspace name and the
//                             member's session hashes mapped to the scope
//   memberof:<own scope>   -> the shared scopes this account belongs to
//
// The Rust side is the authority on roles: the member's session row in the
// shared database carries the role, and api::guard enforces it on every
// request. These records only decide WHICH database a session reaches, so a
// member session can never reach a scope it has no `mem:` record for, and a
// removed member's session records are dropped at once.
//
// `store` is a small key-value interface (get, put, del, addTo, removeFrom)
// so the logic is checked without AWS in verify-members.cjs.
const { createHash } = require("node:crypto");

const hash = (s) => createHash("sha256").update(s).digest("hex");
const SESSION_SECONDS = 604800;
const MAX_SIDS = 50;
const own = (rec) => rec?.own || rec?.scope;
const accountOf = (email) => "account:" + hash(String(email).trim().toLowerCase());
const memKey = (scope, email) => "mem:" + scope + ":" + hash(String(email).trim().toLowerCase());

const INVITE = /^\/api\/invites\/([0-9a-f]{64})(\/accept)?$/;

// The shared scope an invite link belongs to, or null.
async function inviteTarget(store, token) {
  const rec = await store.get("invite:" + hash(token));
  if (!rec?.scope?.startsWith("account:") || typeof rec.email !== "string") return null;
  return { scope: rec.scope, email: rec.email };
}

// Accept is allowed only for a session whose OWN account is the invited
// email's account. Returns the own scope, or an [status, message] refusal.
function acceptCheck(session, invite) {
  if (!invite) return { refuse: [410, "This invite link has closed."] };
  const mine = own(session);
  if (!mine?.startsWith("account:")) return { refuse: [401, "Sign in to continue."] };
  if (mine !== accountOf(invite.email))
    return { refuse: [403, "This invite is for another email. Sign in with the invited email."] };
  if (mine === invite.scope) return { refuse: [409, "This is your own workspace."] };
  return { own: mine };
}

async function recordInvite(store, { token, scope, email, expires }) {
  await store.put("invite:" + hash(token), {
    scope,
    email: String(email).trim().toLowerCase(),
    purgeAt: Math.ceil(expires / 1000),
  });
}

function now() {
  return Math.floor(Date.now() / 1000);
}

// Point one session at a shared scope and remember it under the member.
async function mapSession(store, { session, scope, own: mine, email, role, name }) {
  const sid = hash(session);
  await store.put("sid:" + sid, { scope, own: mine, member: true, role, purgeAt: now() + SESSION_SECONDS });
  const key = memKey(scope, email);
  const prior = (await store.get(key)) || {};
  const sids = [...(prior.sids || []).filter((s) => s !== sid), sid].slice(-MAX_SIDS);
  await store.put(key, { scope, email: String(email).trim().toLowerCase(), role, name: name || prior.name || "", sids });
  await store.addTo("memberof:" + mine, "scopes", scope);
}

async function recordJoin(store, args) {
  await mapSession(store, args);
  if (args.token) await store.del("invite:" + hash(args.token));
}

// Drop every session record a removed member has on this scope. The current
// session, when it is the member leaving, goes back to their own account.
async function revoke(store, scope, email, current) {
  const key = memKey(scope, email);
  const rec = await store.get(key);
  for (const sid of rec?.sids || []) await store.del("sid:" + sid, scope);
  await store.del(key);
  const mine = accountOf(email);
  await store.removeFrom("memberof:" + mine, "scopes", scope);
  if (current?.session && own(current.record) === mine && current.record?.scope === scope)
    await store.put("sid:" + hash(current.session), { scope: mine, purgeAt: now() + SESSION_SECONDS });
}

// After a members change in the shared database: drop removed members and
// keep each member's role and workspace name current.
async function applyRoster(store, scope, roster, current, name) {
  if (!roster) return;
  for (const email of roster.revoked || []) if (typeof email === "string") await revoke(store, scope, email, current);
  for (const m of roster.members || []) {
    const key = memKey(scope, m.email);
    const rec = await store.get(key);
    if (rec && (rec.role !== m.role || (name && rec.name !== name)))
      await store.put(key, { ...rec, role: m.role, name: name || rec.name });
    // The role on each live session record follows the new role at once
    // (the operator reads it for routes it answers itself, like voice).
    if (rec && rec.role !== m.role)
      for (const sid of rec.sids || []) {
        const live = await store.get("sid:" + sid);
        if (live?.member && live.scope === scope) await store.put("sid:" + sid, { ...live, role: m.role });
      }
  }
}

// Hosted workspace list: the account's own workspace and the shared ones.
async function listWorkspaces(store, session) {
  const mine = own(session);
  const out = [{ id: "own", name: "Your workspace", role: "owner", active: session.scope === mine }];
  const scopes = (await store.get("memberof:" + mine))?.scopes || [];
  for (const scope of scopes) {
    const rec = await store.get("mem:" + scope + ":" + mine.slice("account:".length));
    if (!rec) continue;
    out.push({ id: scope, name: rec.name || "Shared workspace", role: rec.role, active: session.scope === scope });
  }
  return out;
}

// Where a switch may go: the own account, or a scope with a `mem:` record
// for this account. Anything else is refused.
async function switchTarget(store, session, wanted) {
  const mine = own(session);
  if (!mine?.startsWith("account:")) return null;
  if (wanted === "own" || wanted === mine) return { kind: "own", scope: mine };
  if (typeof wanted !== "string" || !wanted.startsWith("account:")) return null;
  const rec = await store.get("mem:" + wanted + ":" + mine.slice("account:".length));
  if (!rec?.email || accountOf(rec.email) !== mine) return null;
  return { kind: "shared", scope: wanted, email: rec.email, role: rec.role, name: rec.name };
}

async function switchOwn(store, session, mine) {
  await store.put("sid:" + hash(session), { scope: mine, purgeAt: now() + SESSION_SECONDS });
}

// Billing on hosted is answered by the operator for the session's scope, so
// a member session never reaches it: billing stays with the account owner.
const memberSession = (rec) => rec?.member === true;

// The invite email leaves by Amazon SES, like site sign-in codes. Without a
// sender address it is not sent and the owner copies the link instead.
const SENDER = /^[^\s@<>]+@[^\s@<>]+$/;
function display(name, from) {
  if (typeof name !== "string" || !name) return from;
  const quoted = /^[\x20-\x7e]+$/.test(name)
    ? `"${name.replace(/["\\]/g, "")}"`
    : `=?UTF-8?B?${Buffer.from(name, "utf8").toString("base64")}?=`;
  return `${quoted} <${from}>`;
}
function inviteEmail({ to, url, workspace, brand, role }) {
  const label = brand || workspace || "Untl";
  const article = /^[aeiou]/i.test(role || "") ? "an" : "a";
  return {
    from: display(label, process.env.UNTL_INVITE_FROM || process.env.UNTL_SITE_FROM || ""),
    to,
    subject: `You are invited to ${label} on Untl`,
    text:
      `You are invited to join ${label} as ${article} ${role}.\n\n` +
      `Open this link to join. Sign in with ${to}:\n${url}\n\n` +
      "The link works once, for 7 days. If you did not expect it, you can ignore this email.\n",
  };
}
let ses;
async function sendInvite(message) {
  const from = process.env.UNTL_INVITE_FROM || process.env.UNTL_SITE_FROM || "";
  if (!SENDER.test(from)) return false;
  const { SESv2Client, SendEmailCommand } = require("@aws-sdk/client-sesv2");
  ses ||= new SESv2Client({ region: process.env.AWS_REGION || "us-east-1", maxAttempts: 2 });
  await ses.send(
    new SendEmailCommand({
      FromEmailAddress: message.from,
      Destination: { ToAddresses: [message.to] },
      Content: {
        Simple: {
          Subject: { Data: message.subject, Charset: "UTF-8" },
          Body: { Text: { Data: message.text, Charset: "UTF-8" } },
        },
      },
    }),
  );
  return true;
}

// The DynamoDB form of `store`, beside the other workspace records.
function dynamoStore(db, TableName, key, cmds) {
  const { GetItemCommand, PutItemCommand, DeleteItemCommand, UpdateItemCommand } = cmds;
  const decode = (item) => {
    if (!item) return null;
    if (item.purgeAt && Number(item.purgeAt.N) <= Date.now() / 1000) return null;
    const out = {};
    for (const [k, v] of Object.entries(item)) {
      if (k === "id") continue;
      out[k] = v.S ?? (v.N !== undefined ? Number(v.N) : v.BOOL ?? v.SS ?? (v.L ? v.L.map((x) => x.S) : undefined));
    }
    return out;
  };
  const encode = (fields) => {
    const item = {};
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined || v === null) continue;
      if (typeof v === "boolean") item[k] = { BOOL: v };
      else if (typeof v === "number") item[k] = { N: String(v) };
      else if (Array.isArray(v)) item[k] = { L: v.map((s) => ({ S: String(s) })) };
      else item[k] = { S: String(v) };
    }
    return item;
  };
  return {
    async get(id) {
      const r = await db.send(new GetItemCommand({ TableName, Key: key(id), ConsistentRead: true }));
      return decode(r.Item);
    },
    async put(id, fields) {
      await db.send(new PutItemCommand({ TableName, Item: { ...key(id), ...encode(fields) } }));
    },
    async del(id, scope) {
      try {
        await db.send(
          new DeleteItemCommand({
            TableName,
            Key: key(id),
            ...(scope
              ? { ConditionExpression: "#s = :s", ExpressionAttributeNames: { "#s": "scope" },
                  ExpressionAttributeValues: { ":s": { S: scope } } }
              : {}),
          }),
        );
      } catch (e) {
        if (e.name !== "ConditionalCheckFailedException") throw e;
      }
    },
    async addTo(id, attr, value) {
      await db.send(new UpdateItemCommand({ TableName, Key: key(id), UpdateExpression: "ADD #a :v",
        ExpressionAttributeNames: { "#a": attr }, ExpressionAttributeValues: { ":v": { SS: [value] } } }));
    },
    async removeFrom(id, attr, value) {
      await db.send(new UpdateItemCommand({ TableName, Key: key(id), UpdateExpression: "DELETE #a :v",
        ExpressionAttributeNames: { "#a": attr }, ExpressionAttributeValues: { ":v": { SS: [value] } } }));
    },
  };
}

module.exports = {
  INVITE,
  hash,
  accountOf,
  inviteTarget,
  acceptCheck,
  recordInvite,
  recordJoin,
  mapSession,
  revoke,
  applyRoster,
  listWorkspaces,
  switchTarget,
  switchOwn,
  memberSession,
  inviteEmail,
  sendInvite,
  dynamoStore,
};
