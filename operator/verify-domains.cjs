// Checks the AWS half of an owner's own subdomain against in-memory fakes:
// no certificate before the TXT proof, a host shows "live" only when the
// proof, the certificate and the traffic record all hold, only the workspace
// that set a host up takes its parts down, an address with an HTTPS setup
// Untl did not make is never used or touched, and a removal AWS refuses for
// now is finished later. Run: node --test verify-domains.cjs
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { finish } = require("./domains.js");

function fakes() {
  const records = new Map(), domains = new Map(), deleted = [], pendingHosts = new Map();
  const certs = new Map();
  const dns = { txt: new Map(), cname: new Map() };
  let busy = 0;
  const aws = {
    requested: 0,
    async requestCertificate(host) {
      aws.requested++;
      const arn = "arn:cert:" + host;
      certs.set(arn, { status: "PENDING_VALIDATION", domain: host, record: { name: "_v." + host + ".", value: "_x.acm.aws." } });
      return arn;
    },
    async describeCertificate(arn) { return certs.get(arn) || null; },
    async deleteCertificate(arn) {
      if (busy > 0) { busy--; throw Object.assign(Error("in use"), { name: "ResourceInUseException" }); }
      deleted.push(arn); certs.delete(arn);
    },
    async getDomain(host) { return domains.get(host) || null; },
    async createDomain(host, certArn) { const d = { target: "d-1.execute-api.aws", certArn, tag: host, maps: [] }; domains.set(host, d); return d; },
    async deleteDomain(host) { deleted.push("domain:" + host); domains.delete(host); },
    async mappings(host) { return domains.get(host)?.maps || []; },
    async createMapping(host, api) { domains.get(host).maps.push({ id: "m-" + api, api }); },
    async deleteMapping(host, id) { deleted.push("mapping:" + id); const d = domains.get(host); d.maps = d.maps.filter((m) => m.id !== id); },
  };
  const store = {
    async get(host) { return records.get(host) || null; },
    async put(host, record) { records.set(host, { ...record }); },
    async drop(host) { records.delete(host); },
    async pending(scope) { return [...(pendingHosts.get(scope) || [])]; },
    async pend(scope, host, add) {
      const set = pendingHosts.get(scope) || new Set();
      if (add) set.add(host); else set.delete(host);
      pendingHosts.set(scope, set);
    },
  };
  const resolve = {
    async resolveTxt(name) { return (dns.txt.get(name) || []).map((v) => [v]); },
    async resolveCname(name) { return dns.cname.get(name) || []; },
  };
  return { aws, store, resolve, certs, dns, deleted, records, domains, pendingHosts, inUseOnce: () => { busy = 1; } };
}

const host = "support.example.test";
const site = { host, appId: "a".repeat(64), active: false, plan: { mode: "open" },
  records: [{ type: "TXT", name: "_untl." + host, value: "untl-site-v1=a.n" }] };

test("no certificate before the TXT proof, then live with proof, certificate and traffic record", async () => {
  const f = fakes();
  const ctx = { scope: "ws-a", store: f.store, aws: f.aws, apiId: "api1", resolve: f.resolve };
  const waiting = await finish(site, ctx);
  assert.equal(waiting.status, "dns");
  assert.equal(f.aws.requested, 0, "a claim nobody proved requests nothing in AWS");
  assert.ok(!waiting.records.some((r) => r.purpose === "certificate"));
  const proven = { ...site, active: true };
  assert.equal((await finish(proven, ctx)).status, "dns");
  assert.equal(f.aws.requested, 1);
  f.dns.cname.set("_v." + host, ["_x.acm.aws"]);
  assert.equal((await finish(proven, ctx)).status, "issuing");
  f.certs.get("arn:cert:" + host).status = "ISSUED";
  const view = await finish(proven, ctx);
  assert.equal(view.records.find((r) => r.purpose === "traffic").value, "d-1.execute-api.aws");
  f.dns.cname.set(host, ["d-1.execute-api.aws."]);
  assert.equal((await finish(proven, ctx)).status, "live");

  // Another workspace removing the same host name touches nothing in AWS.
  await finish({ host, removed: true }, { ...ctx, scope: "ws-b" });
  assert.deepEqual(f.deleted, []);
  // A detach the runtime did not apply to this app touches nothing either.
  await finish({ host, removed: true, released: false }, ctx);
  assert.deepEqual(f.deleted, []);
  await finish({ host, removed: true, released: true }, ctx);
  assert.deepEqual(f.deleted, ["mapping:m-api1", "domain:" + host, "arn:cert:" + host]);
  assert.ok(!f.records.has(host));
});

test("an address with an HTTPS setup Untl did not make is refused and never touched", async () => {
  const f = fakes();
  const ctx = { scope: "ws-a", store: f.store, aws: f.aws, apiId: "api1", resolve: f.resolve };
  // An infra/site Terraform address: its own domain, certificate and mapping.
  f.domains.set(host, { target: "d-tf.execute-api.aws", certArn: "arn:cert:tf", maps: [{ id: "tf-map", api: "api1" }] });
  const view = await finish({ ...site, active: true }, ctx);
  assert.equal(view.status, "failed");
  assert.equal(f.aws.requested, 0);
  await finish({ host, removed: true, released: true }, ctx);
  // Even a record left from an earlier claim cannot reach it.
  await f.store.put(host, { scope: "ws-a", appId: site.appId, certArn: "arn:cert:tf" });
  await finish({ host, removed: true, released: true }, ctx);
  assert.deepEqual(f.domains.get(host).maps, [{ id: "tf-map", api: "api1" }]);
  assert.ok(!f.deleted.includes("domain:" + host));

  // On a domain this flow made, a mapping someone else added is kept, and
  // so is the domain under it.
  const own = "own.example.test";
  await finish({ ...site, host: own, active: true }, ctx);
  f.certs.get("arn:cert:" + own).status = "ISSUED";
  await finish({ ...site, host: own, active: true }, ctx);
  f.domains.get(own).maps.push({ id: "theirs", api: "api9" });
  await finish({ host: own, removed: true, released: true }, ctx);
  assert.deepEqual(f.domains.get(own).maps, [{ id: "theirs", api: "api9" }]);
});

test("a removal AWS refuses for now stays pending and finishes on the next request", async () => {
  const f = fakes();
  const ctx = { scope: "ws-a", store: f.store, aws: f.aws, apiId: "api1", resolve: f.resolve };
  await finish({ ...site, active: true }, ctx);
  f.certs.get("arn:cert:" + host).status = "ISSUED";
  await finish({ ...site, active: true }, ctx);
  f.inUseOnce();
  const removed = await finish({ host, removed: true, released: true }, ctx);
  assert.equal(removed.cleanup, "pending");
  assert.ok(f.records.get(host)?.removing, "the record stays until every part is gone");
  assert.ok(f.certs.has("arn:cert:" + host));
  // Any later request from this workspace finishes it.
  await finish({ host: "other.example.test", appId: "b".repeat(64), active: false, records: [] }, ctx);
  assert.ok(!f.certs.has("arn:cert:" + host));
  assert.ok(!f.records.has(host));
  assert.deepEqual(await f.store.pending("ws-a"), []);
});
