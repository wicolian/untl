"use strict";

// The AWS half of an owner's own subdomain: one ACM certificate and one API
// Gateway custom domain with a mapping to the Untl API, per hostname. Rust has
// already checked the owner, the app and the limits, and the runtime has
// already recorded (or removed) the host. Nothing here decides who may serve a
// host: the runtime does, from the TXT proof.
//
// The clients come from the AWS SDK that the Lambda Node.js runtime provides.
// Logs carry names and outcomes only, never a validation value.
//
// Everything this flow creates carries the tag untl:site=<host>, and the IAM
// policy lets it delete only what carries that tag. A host that already has
// an API Gateway domain without the tag (an infra/site address, say) is
// refused, and its mappings are never touched.

const { promises: dnsPromises } = require("node:dns");
const { createHash, randomBytes } = require("node:crypto");

const FAILED = new Set(["FAILED", "VALIDATION_TIMED_OUT", "REVOKED", "EXPIRED", "INACTIVE"]);
const recordId = (host) => "sitedomain:" + host;
const pendingId = (scope) => "sitepending:" + scope;
const TAG = "untl:site";
const inUse = (error) => error?.name === "ResourceInUseException" || error?.name === "ConflictException";
// New certificates a day, per workspace and for the whole AWS account, so
// attach and detach loops cannot use up the account's yearly ACM quota.
const CERTS_PER_SCOPE = 10;
const CERTS_PER_ACCOUNT = 50;
const DAY_MS = 24 * 3600 * 1000;
const CAPPED = "Untl has reached today's limit for new HTTPS certificates. Select Check again tomorrow.";

function sdk(region = process.env.AWS_REGION || "us-east-1") {
  const acm = require("@aws-sdk/client-acm");
  const gw = require("@aws-sdk/client-apigatewayv2");
  const certs = new acm.ACMClient({ region, maxAttempts: 2 });
  const gateway = new gw.ApiGatewayV2Client({ region, maxAttempts: 2 });
  const missing = (error) => error?.name === "NotFoundException" || error?.name === "ResourceNotFoundException";
  return {
    async requestCertificate(host) {
      // A new token per attempt: ACM returns the same certificate for a
      // token reused within an hour, even one that was deleted meanwhile.
      const token = createHash("sha256").update(host + ":" + randomBytes(16).toString("hex")).digest("hex").slice(0, 32);
      const out = await certs.send(new acm.RequestCertificateCommand({
        DomainName: host, ValidationMethod: "DNS", IdempotencyToken: token, Tags: [{ Key: TAG, Value: host }],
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
        return { target: config.ApiGatewayDomainName, certArn: config.CertificateArn, tag: out.Tags?.[TAG] };
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    async createDomain(host, certArn) {
      const out = await gateway.send(new gw.CreateDomainNameCommand({
        DomainName: host,
        DomainNameConfigurations: [{ CertificateArn: certArn, EndpointType: "REGIONAL", SecurityPolicy: "TLS_1_2" }],
        Tags: { [TAG]: host },
      }));
      return { target: out.DomainNameConfigurations?.[0]?.ApiGatewayDomainName, certArn, tag: host };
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

// store: { get, put, drop } for one record per host, and a per-workspace list
// of hosts whose AWS parts still have to come down, over the operator table.
function dynamoStore(db, TableName, key) {
  const { GetItemCommand, PutItemCommand, DeleteItemCommand, UpdateItemCommand } = require("@aws-sdk/client-dynamodb");
  return {
    // One more use of a daily allowance, or false when it is used up.
    async spend(bucket, limit, now) {
      const day = Math.floor(now / DAY_MS);
      try {
        await db.send(new UpdateItemCommand({ TableName, Key: key(`certday:${bucket}:${day}`),
          UpdateExpression: "SET purgeAt = :ttl ADD n :one",
          ConditionExpression: "attribute_not_exists(n) OR n < :limit",
          ExpressionAttributeValues: { ":one": { N: "1" }, ":limit": { N: String(limit) },
            ":ttl": { N: String(Math.floor(now / 1000) + 2 * 86400) } } }));
        return true;
      } catch (error) {
        if (error?.name === "ConditionalCheckFailedException") return false;
        throw error;
      }
    },
    async get(host) {
      const out = await db.send(new GetItemCommand({ TableName, Key: key(recordId(host)), ConsistentRead: true }));
      const item = out.Item;
      return item ? { scope: item.scope?.S, appId: item.appId?.S, certArn: item.certArn?.S || "",
        removing: item.removing?.BOOL === true } : null;
    },
    async put(host, record) {
      await db.send(new PutItemCommand({ TableName, Item: {
        ...key(recordId(host)), scope: { S: record.scope }, appId: { S: record.appId },
        certArn: { S: record.certArn || "" }, removing: { BOOL: record.removing === true },
      } }));
    },
    async drop(host) {
      await db.send(new DeleteItemCommand({ TableName, Key: key(recordId(host)) }));
    },
    async pending(scope) {
      const out = await db.send(new GetItemCommand({ TableName, Key: key(pendingId(scope)), ConsistentRead: true }));
      return out.Item?.hosts?.SS || [];
    },
    async pend(scope, host, add) {
      await db.send(new UpdateItemCommand({ TableName, Key: key(pendingId(scope)),
        UpdateExpression: (add ? "ADD" : "DELETE") + " hosts :h", ExpressionAttributeValues: { ":h": { SS: [host] } } }));
    },
  };
}

// Take down what this flow made for a host, in an order that never orphans:
// our own mapping, then the domain if it is ours and empty, then the
// certificate, and the record last. A step AWS refuses for now (a certificate
// still in use for a few minutes) leaves the host on the pending list, and
// the next request from this workspace tries again.
async function takeDown(host, held, { scope, store, aws, apiId }) {
  try {
    await store.put(host, { ...held, removing: true });
    await store.pend(scope, host, true);
    const domain = await aws.getDomain(host);
    let kept = false;
    if (domain && domain.tag === host) {
      for (const mapping of await aws.mappings(host)) {
        if (mapping.api === apiId) await aws.deleteMapping(host, mapping.id);
      }
      if ((await aws.mappings(host)).length === 0) await aws.deleteDomain(host);
      else kept = true;
    }
    // A kept domain still uses its certificate, so the certificate stays too.
    if (kept) console.warn("Untl site domain kept with its certificate: other mappings", JSON.stringify({ host }));
    else if (held.certArn) await aws.deleteCertificate(held.certArn);
    await store.drop(host);
    await store.pend(scope, host, false);
    return true;
  } catch (error) {
    console.warn("Untl site cleanup pending", JSON.stringify({ host, error: error?.name, later: inUse(error) }));
    return false;
  }
}

async function reconcile(ctx) {
  for (const host of (await ctx.store.pending(ctx.scope)).slice(0, 5)) {
    const held = await ctx.store.get(host);
    if (!held || held.scope !== ctx.scope) await ctx.store.pend(ctx.scope, host, false);
    else if (held.removing) await takeDown(host, held, ctx);
  }
}

// Finish what Rust and the runtime started, and return the view Studio shows.
// A removed host is already refused by the runtime before this runs.
async function finish(site, ctx) {
  const { scope, store, aws, apiId, resolve } = ctx;
  const host = site.host;
  try { await reconcile(ctx); } catch (error) { console.warn("Untl site reconcile failed", JSON.stringify({ error: error?.name })); }
  let held = await store.get(host);
  if (site.removed) {
    // Only the workspace that holds the host, and only when the runtime really
    // released it for this app, takes its AWS parts down.
    if (held && held.scope === scope && site.released !== false) {
      if (!(await takeDown(host, held, ctx))) return { host, removed: true, cleanup: "pending" };
    }
    return { host, removed: true };
  }
  // The runtime gave this app the host, so the AWS parts follow it.
  if (held && held.scope !== scope) {
    await store.pend(held.scope, host, false);
    held = { ...held, scope, removing: false };
    await store.put(host, { ...held, appId: site.appId });
  } else if (held?.removing) {
    await store.pend(scope, host, false);
    held = { ...held, removing: false };
  }
  const records = [];
  for (const record of site.records || []) records.push({ ...record, found: await found("TXT", record.name, record.value, resolve) });
  // No certificate before the TXT proof: a claim on a name nobody proved
  // costs nothing in AWS.
  if (site.active !== true) return { ...site, status: "dns", records };
  let domain = await aws.getDomain(host);
  if (domain && domain.tag !== host) {
    return { ...site, status: "failed", records,
      message: "This address already has an HTTPS setup that Untl did not make. Use another subdomain." };
  }
  let certArn = held?.certArn || "";
  let cert = certArn ? await aws.describeCertificate(certArn) : null;
  if (!cert || cert.domain !== host || FAILED.has(cert.status)) {
    const now = (ctx.clock || Date.now)();
    if (!(await store.spend("scope:" + scope, CERTS_PER_SCOPE, now)) ||
        !(await store.spend("account", CERTS_PER_ACCOUNT, now))) {
      console.warn("Untl site certificate limit", JSON.stringify({ host }));
      return { ...site, status: "failed", records, message: CAPPED };
    }
    if (cert && FAILED.has(cert.status)) {
      try { await aws.deleteCertificate(certArn); } catch (error) { if (!inUse(error)) throw error; }
    }
    certArn = await aws.requestCertificate(host);
    cert = await aws.describeCertificate(certArn);
  }
  await store.put(host, { scope, appId: site.appId, certArn, removing: false });
  if (cert?.status === "ISSUED") {
    if (!domain) domain = await aws.createDomain(host, certArn);
    const maps = await aws.mappings(host);
    if (!maps.some((mapping) => mapping.api === apiId)) await aws.createMapping(host, apiId);
  }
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
  else if (records.find((r) => r.purpose === "traffic")?.found) status = "live";
  return { ...site, status, records };
}

module.exports = { finish, sdk, dynamoStore, found, CERTS_PER_SCOPE, CERTS_PER_ACCOUNT };
