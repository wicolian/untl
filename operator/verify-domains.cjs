// Checks the AWS half of an owner's own subdomain against in-memory fakes:
// only the workspace that set a host up can take its AWS parts down, and a
// host shows "live" only when the TXT proof, the certificate and the traffic
// record all hold. Run: node --test verify-domains.cjs
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { finish } = require("./domains.js");

function fakes() {
  const records = new Map(), domains = new Map(), deleted = [];
  const certs = new Map();
  const dns = { txt: new Map(), cname: new Map() };
  const aws = {
    async requestCertificate(host) {
      const arn = "arn:cert:" + host;
      certs.set(arn, { status: "PENDING_VALIDATION", domain: host, record: { name: "_v." + host + ".", value: "_x.acm.aws." } });
      return arn;
    },
    async describeCertificate(arn) { return certs.get(arn) || null; },
    async deleteCertificate(arn) { deleted.push(arn); certs.delete(arn); },
    async getDomain(host) { return domains.get(host) || null; },
    async createDomain(host, certArn) { const d = { target: "d-1.execute-api.aws", certArn, maps: [] }; domains.set(host, d); return d; },
    async deleteDomain(host) { deleted.push("domain:" + host); domains.delete(host); },
    async mappings(host) { return domains.get(host)?.maps || []; },
    async createMapping(host, api) { domains.get(host).maps.push({ id: "m1", api }); },
    async deleteMapping(host, id) { const d = domains.get(host); d.maps = d.maps.filter((m) => m.id !== id); },
  };
  const store = {
    async get(host) { return records.get(host) || null; },
    async put(host, record) { records.set(host, record); },
    async drop(host) { records.delete(host); },
  };
  const resolve = {
    async resolveTxt(name) { return (dns.txt.get(name) || []).map((v) => [v]); },
    async resolveCname(name) { return dns.cname.get(name) || []; },
  };
  return { aws, store, resolve, certs, dns, deleted, records };
}

test("a host goes live only with its proof, certificate and traffic record, and only its workspace removes it", async () => {
  const f = fakes();
  const host = "support.example.test";
  const site = { host, appId: "a".repeat(64), active: false, plan: { mode: "open" },
    records: [{ type: "TXT", name: "_untl." + host, value: "untl-site-v1=a.n" }] };
  const ctx = { scope: "ws-a", store: f.store, aws: f.aws, apiId: "api1", resolve: f.resolve };
  assert.equal((await finish(site, ctx)).status, "dns");
  f.dns.cname.set("_v." + host, ["_x.acm.aws"]);
  assert.equal((await finish(site, ctx)).status, "issuing");
  f.certs.get("arn:cert:" + host).status = "ISSUED";
  let view = await finish(site, ctx);
  assert.equal(view.status, "dns", "no TXT proof and no traffic record yet");
  assert.equal(view.records.find((r) => r.purpose === "traffic").value, "d-1.execute-api.aws");
  f.dns.cname.set(host, ["d-1.execute-api.aws."]);
  assert.equal((await finish({ ...site, active: true }, ctx)).status, "live");

  // Another workspace removing the same host name touches nothing in AWS.
  await finish({ host, removed: true }, { ...ctx, scope: "ws-b" });
  assert.deepEqual(f.deleted, []);
  assert.ok(f.records.has(host));
  // The workspace that set it up removes the mapping, domain and certificate.
  await finish({ host, removed: true }, ctx);
  assert.deepEqual(f.deleted, ["domain:" + host, "arn:cert:" + host]);
  assert.ok(!f.records.has(host));
});
