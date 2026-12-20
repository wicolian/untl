"use strict";
// Local checks for hosted team workspaces (members.js) against an in-memory
// store that reads expired records as missing, like the operator's `get`:
// an invite is accepted only by the invited email's own account, once and
// before it expires; a member session reaches only scopes it belongs to;
// removing a member drops its session records at once; member sessions never
// reach billing. Run: node --test verify-members.cjs
const { test } = require("node:test");
const assert = require("node:assert/strict");
const m = require("./members.js");

function memory() {
  const items = new Map();
  const live = (v) => v && !(v.purgeAt && v.purgeAt <= Date.now() / 1000);
  return {
    items,
    async get(id) {
      const v = items.get(id);
      return live(v) ? structuredClone(v) : null;
    },
    async put(id, fields) {
      items.set(id, structuredClone(fields));
    },
    async del(id, scope) {
      if (scope && items.get(id)?.scope !== scope) return;
      items.delete(id);
    },
    async addTo(id, attr, value) {
      const v = items.get(id) || {};
      v[attr] = [...new Set([...(v[attr] || []), value])];
      items.set(id, v);
    },
    async removeFrom(id, attr, value) {
      const v = items.get(id);
      if (v) v[attr] = (v[attr] || []).filter((x) => x !== value);
    },
  };
}

const owner = m.accountOf("owner@example.test");
const ana = m.accountOf("ana@example.test");
const token = "a".repeat(64);
const session = "b".repeat(64);
const week = () => Date.now() + 7 * 86400000;

test("an invite is accepted only by the invited email's own account, once, before it expires", async () => {
  const store = memory();
  await m.recordInvite(store, { token, scope: owner, email: "Ana@Example.test", expires: week() });
  const invite = await m.inviteTarget(store, token);
  assert.deepEqual(invite, { scope: owner, email: "ana@example.test" });
  // Another account, a signed-out session, the owner's own session: refused.
  assert.equal(m.acceptCheck({ scope: m.accountOf("eve@example.test") }, invite).refuse[0], 403);
  assert.equal(m.acceptCheck(null, invite).refuse[0], 401);
  assert.equal(m.acceptCheck({ scope: owner }, invite).refuse[0], 403);
  // A session already mapped elsewhere is judged by its own account.
  assert.equal(m.acceptCheck({ scope: m.accountOf("x@y.z"), own: ana, member: true }, invite).own, ana);
  assert.equal(m.acceptCheck({ scope: ana }, invite).own, ana);
  await m.recordJoin(store, { session, scope: owner, own: ana, email: invite.email, role: "viewer", name: "Acme", token });
  // Used once: the link no longer reaches the shared scope.
  assert.equal(await m.inviteTarget(store, token), null);
  assert.equal(m.acceptCheck({ scope: ana }, null).refuse[0], 410);
  // Expired: the record reads as missing.
  await m.recordInvite(store, { token: "c".repeat(64), scope: owner, email: "late@example.test", expires: Date.now() - 1000 });
  assert.equal(await m.inviteTarget(store, "c".repeat(64)), null);
});

test("a member session reaches only the shared scope it belongs to, or its own account", async () => {
  const store = memory();
  await m.recordJoin(store, { session, scope: owner, own: ana, email: "ana@example.test", role: "builder", name: "Acme" });
  const sid = await store.get("sid:" + m.hash(session));
  assert.equal(sid.scope, owner);
  assert.equal(sid.member, true);
  const mapped = { scope: owner, own: ana, member: true };
  const other = m.accountOf("other@example.test");
  assert.equal(await m.switchTarget(store, mapped, other), null);
  assert.equal(await m.switchTarget(store, mapped, "demo:" + "d".repeat(64)), null);
  assert.equal(await m.switchTarget(store, mapped, 42), null);
  assert.deepEqual(await m.switchTarget(store, mapped, "own"), { kind: "own", scope: ana });
  assert.equal((await m.switchTarget(store, { scope: ana }, owner)).kind, "shared");
  // Another account cannot borrow Ana's membership record.
  assert.equal(await m.switchTarget(store, { scope: other }, owner), null);
  const list = await m.listWorkspaces(store, mapped);
  assert.deepEqual(list.map((w) => [w.id, w.role, w.active]), [["own", "owner", false], [owner, "builder", true]]);
  // Billing stays with the account owner.
  assert.equal(m.memberSession(sid), true);
  assert.equal(m.memberSession({ scope: ana }), false);
});

test("removing a member drops every session record it has on that scope at once", async () => {
  const store = memory();
  const second = "e".repeat(64);
  await m.recordJoin(store, { session, scope: owner, own: ana, email: "ana@example.test", role: "viewer" });
  await m.mapSession(store, { session: second, scope: owner, own: ana, email: "ana@example.test", role: "viewer" });
  // A session record for another scope is never touched.
  const elsewhere = m.accountOf("third@example.test");
  await store.put("sid:" + m.hash("f".repeat(64)), { scope: elsewhere });
  await m.applyRoster(store, owner, { members: [], revoked: ["ana@example.test"] }, { session: null });
  assert.equal(await store.get("sid:" + m.hash(session)), null);
  assert.equal(await store.get("sid:" + m.hash(second)), null);
  assert.equal((await store.get("sid:" + m.hash("f".repeat(64)))).scope, elsewhere);
  assert.equal(await m.switchTarget(store, { scope: ana }, owner), null);
  assert.deepEqual((await store.get("memberof:" + ana)).scopes, []);
});

test("a member who leaves goes back to their own account; role changes are kept", async () => {
  const store = memory();
  await m.recordJoin(store, { session, scope: owner, own: ana, email: "ana@example.test", role: "viewer", name: "Acme" });
  await m.applyRoster(store, owner, { members: [{ email: "ana@example.test", role: "builder" }], revoked: [] }, null);
  assert.equal((await m.switchTarget(store, { scope: ana }, owner)).role, "builder");
  assert.equal((await store.get("sid:" + m.hash(session))).role, "builder", "the live session follows the new role");
  const record = { scope: owner, own: ana, member: true };
  await m.applyRoster(store, owner, { members: [], revoked: ["ana@example.test"] }, { session, record });
  const sid = await store.get("sid:" + m.hash(session));
  assert.equal(sid.scope, ana);
  assert.equal(sid.member, undefined);
});

test("the invite email names the workspace brand in the subject and sender", () => {
  process.env.UNTL_SITE_FROM = "hello@untl.fyi";
  const mail = m.inviteEmail({ to: "ana@example.test", url: "https://app.untl.fyi/invite/x", workspace: "Owner",
    brand: "Acme", role: "viewer" });
  assert.equal(mail.from, '"Acme" <hello@untl.fyi>');
  assert.match(mail.subject, /Acme/);
  assert.match(mail.text, /https:\/\/app\.untl\.fyi\/invite\/x/);
  assert.doesNotMatch(mail.text, /\u2014/);
});
