'use strict';

// Offline only. Neither this file nor its store is included in the Lambda zip.
const { randomBytes } = require('node:crypto');
const live = require('./live');
const tables = require('./tables');
function memoryStore() {
  const apps = new Map(), grants = new Map(), rates = new Map();
  const liveHeads = new Map(), livePages = new Map(), liveRates = new Map();
  const tableRows = new Map(), tableSeqs = new Map();
  const hands = new Map(), handWrites = new Map();
  const siteHosts = new Map(), siteCodes = new Map(), siteUsers = new Map(), siteSessions = new Map(),
    siteRates = new Map();
  function activeApp(appId, grant, now) {
    const current = apps.get(appId);
    if (!current || (grant !== undefined && current.grant !== grant) ||
        current.closedAt !== null || current.deadline <= now) {
      throw live.fail(410, 'This app has closed.');
    }
    return current;
  }
  function headFor(appId) {
    if (!liveHeads.has(appId)) liveHeads.set(appId, live.emptyHead());
    return liveHeads.get(appId);
  }
  function pagesFor(appId) {
    if (!livePages.has(appId)) livePages.set(appId, new Map());
    return livePages.get(appId);
  }
  function liveRate(bucket, appId, limit, now, message) {
    const window = Math.floor(now / 10000);
    const key = bucket + ':' + appId + ':' + window;
    const count = (liveRates.get(key)?.window === window ? liveRates.get(key).count : 0) + 1;
    liveRates.set(key, { window, count });
    if (count > limit) throw live.fail(429, message, 'live_rate');
  }
  const store = {
    create(app) {
      if (apps.has(app.id) || grants.has(app.grant)) return false;
      grants.set(app.grant, app.id);
      apps.set(app.id, app);
      return true;
    },
    resolve(grant) { return grants.get(grant); },
    read(id) { return apps.get(id); },
    deadline(app, at, now) {
      const current = apps.get(app.id);
      if (!current || current.grant !== app.grant || current.closedAt !== null ||
          current.deadline <= now) return false;
      apps.set(app.id, { ...current, deadline: at });
      return true;
    },
    close(id, at) {
      const { grant, snapshot, ...app } = apps.get(id);
      app.closedAt ??= at;
      apps.set(id, app);
      return app;
    },
    purge(app) {
      if (app.closedAt === null) throw Error('Live app');
      apps.set(app.id, { ...app, state: '{}' });
      liveHeads.delete(app.id);
      livePages.delete(app.id);
      tableRows.delete(app.id);
      tableSeqs.delete(app.id);
    },
    save(app, state, now, finish=false, track=true) {
      const current = apps.get(app.id);
      if (!current || current.grant !== app.grant || current.closedAt !== null ||
          current.deadline <= now || current.version !== app.version) return false;
      apps.set(app.id, { ...current, version: app.version + 1, state,
        ...(track ? { firstSave: current.firstSave ?? now, lastSave: now } : {}) });
      if(finish)this.close(app.id,now);
      return true;
    },
    allowAction(grant, now) {
      const window = Math.floor(now / 10000);
      const last = rates.get(grant);
      const count = last?.window === window ? last.count + 1 : 1;
      rates.set(grant, { window, count });
      return count <= 30;
    },
    liveHead(appId) {
      return liveHeads.get(appId) || null;
    },
    livePage(appId, page) {
      return livePages.get(appId)?.get(page) || null;
    },
    liveAdd(app, fields, size, now) {
      liveRate('rec', app.id, live.LIMITS.recordRate, now,
        'Too many record changes. Wait a few seconds and try again.');
      activeApp(app.id, app.grant, now);
      const head = headFor(app.id);
      if (head.seq >= live.LIMITS.records) throw live.fail(429, 'This app has reached its 2,000 record limit.', 'live_limit');
      if (head.bytes + size > live.LIMITS.appBytes) throw live.fail(429, 'This app has reached its 3 MB record limit.', 'live_limit');
      const seq = head.seq + 1;
      const page = live.pageOf(seq);
      const id = live.recordId(seq);
      const record = { id, at: now, updated: now, v: 1, fields, ai: {} };
      const pages = pagesFor(app.id);
      const pageData = pages.get(page) || { records: {} };
      pageData.records[id] = record;
      pages.set(page, pageData);
      head.seq = seq;
      head.count = (head.count || 0) + 1;
      head.rev += 1;
      head.bytes += size;
      head.pageRevs[page] = (head.pageRevs[page] || 0) + 1;
      return record;
    },
    liveUpdate(app, id, patch, now) {
      liveRate('rec', app.id, live.LIMITS.recordRate, now,
        'Too many record changes. Wait a few seconds and try again.');
      activeApp(app.id, app.grant, now);
      const seq = live.seqOf(id);
      if (!seq) throw live.fail(404, 'Record not found.');
      const page = live.pageOf(seq);
      const data = pagesFor(app.id).get(page);
      const record = data?.records?.[id];
      if (!record) throw live.fail(404, 'Record not found.');
      const head = headFor(app.id);
      const merged = live.validateFields({ ...record.fields, ...patch });
      const delta = live.fieldBytes(merged) - live.fieldBytes(record.fields);
      if (head.bytes + delta > live.LIMITS.appBytes) throw live.fail(429, 'This app has reached its 3 MB record limit.', 'live_limit');
      record.fields = merged;
      record.updated = now;
      record.v = (record.v || 1) + 1;
      head.rev += 1;
      head.bytes += delta;
      head.pageRevs[page] = (head.pageRevs[page] || 0) + 1;
      return { ...record };
    },
    liveStepBegin(app, stepName, recordId, now, mark) {
      const current = activeApp(app.id, app.grant, now);
      const steps = live.validateSteps(current.steps || []);
      const step = steps.find(s => s.name === stepName);
      if (!step) throw live.fail(400, 'This step is not in the app.');
      liveRate('step', app.id, live.LIMITS.stepRate, now,
        'Too many AI step calls. Wait a few seconds and try again.');
      const head = headFor(app.id);
      const limit = current.aiLimit || live.LIMITS.aiDefault;
      if (head.used >= limit) throw live.fail(429, 'This app has reached its AI step limit.', 'live_ai_limit');
      const base = { appId: app.id, step, steps, workspace: current.workspace || null, demo: current.demo === true };
      if (step.kind === 'record') {
        if (typeof recordId !== 'string' || !recordId) throw live.fail(400, 'Choose a record for this step.');
        const seq = live.seqOf(recordId);
        if (!seq) throw live.fail(404, 'Record not found.');
        const page = live.pageOf(seq);
        const record = pagesFor(app.id).get(page)?.records?.[recordId];
        if (!record) throw live.fail(404, 'Record not found.');
        const claimKey = stepName + ':' + recordId;
        const claim = head.claims[claimKey];
        if (claim && claim.u > now) throw live.fail(409, 'This step is already running on this record.');
        head.claims[claimKey] = { u: now + live.LIMITS.claimMs, m: mark };
        head.used += 1;
        head.rev += 1;
        head.pageRevs[page] = (head.pageRevs[page] || 0) + 1;
        const forV = record.v;
        record.ai = { ...record.ai, [stepName]: { status: 'running', forV } };
        return { ...base, kind: 'record', input: live.stepInput(step, record.fields, record.ai),
          forV, recordId, mark };
      }
      const records = store.liveRecords(app.id);
      const reduced = live.allInput(step, records.records.map(r => ({ fields: r.fields, ai: r.ai })));
      head.used += 1;
      head.rev += 1;
      return { ...base, kind: 'all', input: reduced.input, count: reduced.count, forV: null, recordId: null, mark: null };
    },
    liveStepEnd(op) {
      activeApp(op.appId, undefined, op.now);
      const head = headFor(op.appId);
      const ok = op.ok === true;
      const tokens = Number(op.tokens) || 0;
      const cost = Number(op.cost) || 0;
      const entry = live.stepEntry(op, ok, tokens);
      let record = null;
      if (op.kind === 'record') {
        const seq = live.seqOf(op.recordId);
        if (!seq) throw live.fail(400, 'Record not found.');
        const page = live.pageOf(seq);
        const claimKey = op.step + ':' + op.recordId;
        const claim = head.claims[claimKey];
        if (!claim || claim.m !== op.mark) throw live.fail(409, 'This step is no longer running.');
        record = pagesFor(op.appId).get(page)?.records?.[op.recordId];
        if (!record) throw live.fail(409, 'This step is no longer running.');
        delete head.claims[claimKey];
        record.ai = { ...record.ai, [op.step]: entry };
        head.rev += 1;
        head.pageRevs[page] = (head.pageRevs[page] || 0) + 1;
      } else {
        if (ok && op.report) head.reports[op.step] = op.report;
        head.rev += 1;
      }
      head.calls += 1;
      head.tokens += tokens;
      head.cost += cost;
      if (!ok) {
        head.failed += 1;
        head.used = Math.max(0, head.used - 1);
      }
      return op.kind === 'record' ? { record: { ...record } } : { at: op.report?.at || op.now };
    },
    liveAssistBegin(app, question, turns, now) {
      const current = activeApp(app.id, app.grant, now);
      const assistant = live.validateAssistant(current.assistant);
      if (!assistant) throw live.fail(400, 'This app has no assistant.');
      liveRate('step', app.id, live.LIMITS.stepRate, now,
        'Too many AI step calls. Wait a few seconds and try again.');
      const head = headFor(app.id);
      const limit = current.aiLimit || live.LIMITS.aiDefault;
      if (head.used >= limit) throw live.fail(429, 'This app has reached its AI step limit.', 'live_ai_limit');
      const steps = live.validateSteps(current.steps || []);
      const records = store.liveRecords(app.id).records;
      let state = null;
      try { state = JSON.parse(current.state); } catch { state = null; }
      let snapshot = {};
      try { snapshot = JSON.parse(current.snapshot) || {}; } catch { snapshot = {}; }
      const input = live.assistInput(records, steps, state, snapshot.data, snapshot.links);
      head.used += 1;
      head.rev += 1;
      let title = '';
      try { title = JSON.parse(current.snapshot).title || ''; } catch { title = ''; }
      return { appId: app.id, title, assistant, steps, records: input.records, total: input.total,
        truncated: input.truncated, fields: input.fields, answers: input.answers,
        tables: input.tables, links: input.links, question, turns,
        workspace: current.workspace || null, demo: current.demo === true };
    },
    liveAssistEnd(op) {
      activeApp(op.appId, undefined, op.now);
      const head = headFor(op.appId);
      const ok = op.ok === true;
      const tokens = Number(op.tokens) || 0;
      const cost = Number(op.cost) || 0;
      head.calls += 1;
      head.tokens += tokens;
      head.cost += cost;
      head.rev += 1;
      if (!ok) {
        head.failed += 1;
        head.used = Math.max(0, head.used - 1);
      }
      return { at: op.now };
    },
    liveRecords(appId, known) {
      const app = apps.get(appId);
      if (!app) throw live.fail(404, 'App not found.');
      const head = headFor(appId);
      if (Number.isInteger(known) && known > 0 && known === head.rev) return { unchanged: true, rev: head.rev };
      const records = [];
      for (const page of Object.keys(head.pageRevs)) {
        const data = pagesFor(appId).get(Number(page));
        if (!data) continue;
        records.push(...Object.values(data.records));
      }
      records.sort((a, b) => live.seqOf(a.id) - live.seqOf(b.id));
      return {
        rev: head.rev,
        records: records.map(r => ({ ...r })),
        reports: { ...head.reports },
        ai: {
          calls: head.calls, tokens: head.tokens, cost: head.cost, failed: head.failed,
          used: head.used, limit: app.aiLimit || live.LIMITS.aiDefault,
        },
      };
    },
    async tableList(app, schema, table, now) {
      activeApp(app.id, app.grant, now);
      liveRate('table', app.id, 300, now, 'Too many table reads. Wait a few seconds and try again.');
      return tables.presentRows(schema, table, tableRows.get(app.id) || {});
    },
    async tableFn(app, schema, functions, name, input, owner, now) {
      activeApp(app.id, app.grant, now);
      liveRate('fn', app.id, 120, now, 'Too many function calls. Wait a few seconds and try again.');
      const rows = tableRows.get(app.id) || {};
      const seq = tableSeqs.get(app.id) || 0;
      const result = await tables.callFunction({ schema, functions, name, input, rows, seq, owner });
      tableRows.set(app.id, result.rows);
      tableSeqs.set(app.id, result.seq);
      return result.value;
    },
    release(app, snapshot, steps, aiLimit, assistant, embed, release, now, marks) {
      const current = apps.get(app.id);
      if (!current || current.closedAt !== null || current.deadline <= now) return false;
      if ((Number(current.release) || 0) + 1 !== release) return false;
      const next = { ...current, snapshot, release, steps, aiLimit };
      if (marks) {
        if (marks.workspace !== undefined) next.workspace = marks.workspace;
        next.demo = marks.demo === true;
      }
      if (assistant) next.assistant = assistant; else delete next.assistant;
      if (embed) next.embed = embed; else delete next.embed;
      apps.set(app.id, next);
      return true;
    },
    livePurge(app) {
      liveHeads.delete(app.id);
      livePages.delete(app.id);
      tableRows.delete(app.id);
      tableSeqs.delete(app.id);
    },
    // Custom site hosts and their end users, the same contract as dynamo.js.
    async siteHostGet(host) {
      const entry = siteHosts.get(host);
      return entry ? { ...entry } : null;
    },
    async siteHostPut(entry, expected) {
      const current = siteHosts.get(entry.host);
      if (expected ? !current || current.app !== expected.app || current.nonce !== expected.nonce ||
          current.conn !== expected.conn : current) {
        return false;
      }
      siteHosts.set(entry.host, { ...entry });
      return true;
    },
    async siteHostDrop(host, app) {
      if (siteHosts.get(host)?.app === app) siteHosts.delete(host);
    },
    async siteCodeSet(app, email, salt, hash, expires) {
      siteCodes.set(app + ':' + email, { salt, hash, tries: 0, expires });
    },
    async siteCodeTry(app, email, limit, now) {
      const code = siteCodes.get(app + ':' + email);
      if (!code || code.tries >= limit || code.expires <= now) return null;
      code.tries += 1;
      return { ...code };
    },
    async siteCodeUse(app, email, hash) {
      const code = siteCodes.get(app + ':' + email);
      if (!code || code.hash !== hash) return false;
      siteCodes.delete(app + ':' + email);
      return true;
    },
    async siteUserEnsure(app, email, now) {
      const name = app + ':' + email;
      if (!siteUsers.has(name)) siteUsers.set(name, { user: randomBytes(16).toString('hex'), first: now });
      siteUsers.get(name).last = now;
      return siteUsers.get(name).user;
    },
    async siteSessionSet(hash, session) { siteSessions.set(hash, { ...session }); },
    async siteSessionGet(hash) {
      const session = siteSessions.get(hash);
      return session ? { ...session } : null;
    },
    async siteSessionDrop(hash) { siteSessions.delete(hash); },
    async siteRate(bucket, limit, windowMs, now) {
      const name = bucket + ':' + Math.floor(now / windowMs);
      const count = (siteRates.get(name) || 0) + 1;
      siteRates.set(name, count);
      return count <= limit;
    },
    async siteRateUsed(bucket, windowMs, now) {
      return siteRates.get(bucket + ':' + Math.floor(now / windowMs)) || 0;
    },
    // Hands: the owner's private settings for an app's tools, never served to a guest.
    handsGet(appId) { return hands.get(appId) || null; },
    handsSet(appId, text) { hands.set(appId, text); },
    // The write key is taken before the post, so a second call cannot post twice.
    handsClaim(appId, writeKey, now) {
      const name = appId + ':' + writeKey;
      const current = handWrites.get(name);
      if (current && current.status !== 'failed') return current.status;
      handWrites.set(name, { status: 'running', at: now });
      return null;
    },
    liveDone(app, id, action, entry, status, writeKey, now) {
      activeApp(app.id, app.grant, now);
      handWrites.set(app.id + ':' + writeKey, { status, at: now });
      const seq = live.seqOf(id);
      const page = seq && live.pageOf(seq);
      const record = seq && pagesFor(app.id).get(page)?.records?.[id];
      if (!record) throw live.fail(404, 'Record not found.');
      record.done = { ...(record.done || {}), [action]: entry };
      const head = headFor(app.id);
      head.rev += 1;
      head.pageRevs[page] = (head.pageRevs[page] || 0) + 1;
      return { ...record };
    },
  };
  return store;
}

async function main() {
  const { createHandler } = require('./index');
  const handler = createHandler(memoryStore(), Date.now, require('node:path').join(__dirname, '../web/dist'));
  const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
  let result;
  if (Array.isArray(input)) {
    result = [];
    for (const event of input) result.push(await handler(event));
  } else if (input && typeof input.server === 'string' && !('op' in input) && !('requestContext' in input)) {
    const { reduce } = require('./sandbox');
    result = await reduce(input.server, input.input ?? {}, input.state ?? {}, input.data ?? {}, input.links ?? []);
  } else {
    result = await handler(input);
  }
  process.stdout.write(JSON.stringify(result) + '\n');
}

if (require.main === module) main().catch(() => {
  process.stdout.write('{"error":"Unable to run the supplied JSON."}\n');
  process.exitCode = 1;
});

module.exports = { memoryStore };
