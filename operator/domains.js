"use strict";

// The AWS half of an owner's own subdomain: one ACM certificate and one API
// Gateway custom domain with a mapping to the Untl API, per hostname. Rust has
// already checked the owner, the app and the limits, and the runtime has
// already recorded (or removed) the host. Nothing here decides who may serve a
// host: the runtime does, from the TXT proof.
//
// The clients come from the AWS SDK that the Lambda Node.js runtime provides.
// Logs carry names and outcomes only, never a validation value.

const { promises: dnsPromises } = require("node:dns");
const { createHash } = require("node:crypto");

const FAILED = new Set(["FAILED", "VALIDATION_TIMED_OUT", "REVOKED", "EXPIRED", "INACTIVE"]);
const recordId = (host) => "sitedomain:" + host;

function sdk(region = process.env.AWS_REGION || "us-east-1") {
  const acm = require("@aws-sdk/client-acm");
  const gw = require("@aws-sdk/client-apigatewayv2");
  const certs = new acm.ACMClient({ region, maxAttempts: 2 });
  const gateway = new gw.ApiGatewayV2Client({ region, maxAttempts: 2 });
  const missing = (error) => error?.name === "NotFoundException" || error?.name === "ResourceNotFoundException";
  return {
    async requestCertificate(host) {
      const token = createHash("sha256").update(host).digest("hex").slice(0, 32);
      const out = await certs.send(new acm.RequestCertificateCommand({
        DomainName: host, ValidationMethod: "DNS", IdempotencyToken: token,
      }));
      return out.CertificateArn;
    },
    async describeCertificate(arn) {
      try {
        const out = await certs.send(new acm.DescribeCertificateCommand({ CertificateArn: arn }));
        const cert = out.Certificate || {};
        const record = cert.DomainValidationOptions?.[0]?.ResourceRecord;
        return { status: cert.Status, domain: cert.DomainName,
          record: record ? { name: record.Name, value: record.Value } : null };
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    async deleteCertificate(arn) {
      try { await certs.send(new acm.DeleteCertificateCommand({ CertificateArn: arn })); }
      catch (error) { if (!missing(error)) throw error; }
    },
    async getDomain(host) {
      try {
        const out = await gateway.send(new gw.GetDomainNameCommand({ DomainName: host }));
        const config = out.DomainNameConfigurations?.[0] || {};
        return { target: config.ApiGatewayDomainName, certArn: config.CertificateArn };
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    async createDomain(host, certArn) {
      const out = await gateway.send(new gw.CreateDomainNameCommand({
        DomainName: host,
        DomainNameConfigurations: [{ CertificateArn: certArn, EndpointType: "REGIONAL", SecurityPolicy: "TLS_1_2" }],
      }));
      return { target: out.DomainNameConfigurations?.[0]?.ApiGatewayDomainName, certArn };
    },
    async deleteDomain(host) {
      try { await gateway.send(new gw.DeleteDomainNameCommand({ DomainName: host })); }
      catch (error) { if (!missing(error)) throw error; }
    },
    async mappings(host) {
      try {
        const out = await gateway.send(new gw.GetApiMappingsCommand({ DomainName: host }));
        return (out.Items || []).map((item) => ({ id: item.ApiMappingId, api: item.ApiId }));
      } catch (error) {
        if (missing(error)) return [];
        throw error;
      }
    },
    async createMapping(host, api) {
      await gateway.send(new gw.CreateApiMappingCommand({ DomainName: host, ApiId: api, Stage: "$default" }));
    },
    async deleteMapping(host, id) {
      try { await gateway.send(new gw.DeleteApiMappingCommand({ DomainName: host, ApiMappingId: id })); }
      catch (error) { if (!missing(error)) throw error; }
    },
  };
}

async function found(kind, name, want, resolve = dnsPromises) {
  if (!name || !want) return false;
  const clean = (value) => String(value).toLowerCase().replace(/\.$/, "");
  let timer;
  try {
    const answer = await Promise.race([
      kind === "TXT" ? resolve.resolveTxt(clean(name)) : resolve.resolveCname(clean(name)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error("dns-timeout")), 2500); }),
    ]);
    const values = kind === "TXT" ? answer.map((parts) => parts.join("")) : answer.map(clean);
    return values.some((value) => clean(value) === clean(want));
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// store: { get(host), put(host, record), drop(host) } over the operator table.
function dynamoStore(db, TableName, key) {
  const { GetItemCommand, PutItemCommand, DeleteItemCommand } = require("@aws-sdk/client-dynamodb");
  return {
    async get(host) {
      const out = await db.send(new GetItemCommand({ TableName, Key: key(recordId(host)), ConsistentRead: true }));
      const item = out.Item;
      return item ? { scope: item.scope?.S, appId: item.appId?.S, certArn: item.certArn?.S } : null;
    },
    async put(host, record) {
      await db.send(new PutItemCommand({ TableName, Item: {
        ...key(recordId(host)), scope: { S: record.scope }, appId: { S: record.appId },
        certArn: { S: record.certArn },
      } }));
    },
    async drop(host) {
      await db.send(new DeleteItemCommand({ TableName, Key: key(recordId(host)) }));
    },
  };
}

// Finish what Rust and the runtime started, and return the view Studio shows.
// A removed host is already refused by the runtime before this runs.
async function finish(site, { scope, store, aws, apiId, resolve }) {
  const host = site.host;
  const held = await store.get(host);
  if (site.removed) {
    // Only the workspace that set the host up takes its AWS parts down.
    if (held && held.scope === scope) {
      for (const mapping of await aws.mappings(host)) await aws.deleteMapping(host, mapping.id);
      const domain = await aws.getDomain(host);
      if (domain && domain.certArn === held.certArn) await aws.deleteDomain(host);
      await store.drop(host);
      try { await aws.deleteCertificate(held.certArn); }
      catch (error) { console.warn("Untl site certificate kept", JSON.stringify({ host, error: error?.name })); }
    }
    return { host, removed: true };
  }
  // The runtime gave this app the host, so the host-level AWS parts follow it.
  let certArn = held?.certArn;
  let cert = certArn ? await aws.describeCertificate(certArn) : null;
  if (!cert || cert.domain !== host || FAILED.has(cert.status)) {
    if (cert && FAILED.has(cert.status) && held?.scope === scope) await aws.deleteCertificate(certArn);
    certArn = await aws.requestCertificate(host);
    cert = await aws.describeCertificate(certArn);
  }
  await store.put(host, { scope, appId: site.appId, certArn });
  let domain = null;
  if (cert?.status === "ISSUED") {
    domain = await aws.getDomain(host);
    if (!domain) domain = await aws.createDomain(host, certArn);
    const maps = await aws.mappings(host);
    if (!maps.some((mapping) => mapping.api === apiId)) await aws.createMapping(host, apiId);
  }
  const records = [];
  for (const record of site.records || []) records.push({ ...record, found: await found("TXT", record.name, record.value, resolve) });
  if (cert?.record) {
    records.push({ type: "CNAME", purpose: "certificate", name: cert.record.name.replace(/\.$/, ""),
      value: cert.record.value.replace(/\.$/, ""),
      found: await found("CNAME", cert.record.name, cert.record.value, resolve) });
  }
  if (domain?.target) {
    records.push({ type: "CNAME", purpose: "traffic", name: host, value: domain.target,
      found: await found("CNAME", host, domain.target, resolve) });
  }
  let status = "dns";
  if (!cert || FAILED.has(cert.status)) status = "failed";
  else if (cert.status !== "ISSUED") status = records.find((r) => r.purpose === "certificate")?.found ? "issuing" : "dns";
  else if (site.active === true && records.find((r) => r.purpose === "traffic")?.found) status = "live";
  return { ...site, status, records };
}

module.exports = { finish, sdk, dynamoStore, found };
