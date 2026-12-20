'use strict';

// Offline only. Neither this file nor its store is included in the Lambda zip.
const { randomBytes } = require('node:crypto');
const live = require('./live');
const tables = require('./tables');
const guestdata = require('./guestdata');
function memoryStore() {
  const apps = new Map(), grants = new Map(), rates = new Map();
  const liveHeads = new Map(), livePages = new Map(), liveRates = new Map();
  const tableRows = new Map(), tableSeqs = new Map(), tableVersions = new Map();
  // Prospect connections (docs/bring-your-data.md): one per app, person and source.
  const guestConns = new Map(), guestEvents = new Map();
  // Shared map objects, keyed by store and object, never by app. Nothing here
  // is dropped when an app closes or is purged.
  const sharedRows = new Map(), sharedSeqs = new Map(), sharedVersions = new Map(), storeOwners = new Map();
  const sharedKey = binding => binding.store + ':' + binding.object;
  const OTHER_WORKSPACE = 'This map object belongs to another workspace.';
  function bindingStoreOf(text) {
    try { return Object.values(JSON.parse(text).tables || {})[0]?.store || null; } catch { return null; }
  }
  function checkOwner(text, owner) {
    const store = text ? bindingStoreOf(text) : null;
    if (store && !owner) throw live.fail(400, tables.NO_WORKSPACE);
    if (store && storeOwners.has(store) && storeOwners.get(store) !== owner) throw live.fail(403, OTHER_WORKSPACE);
    return store;
  }
  function claimOwner(store, owner) {
    if (store && !storeOwners.has(store)) storeOwners.set(store, owner);
  }
  function loadRows(app, schema, readable) {
    const own = tableRows.get(app.id) || {};
    const rows = {};
    for (const [name, list] of Object.entries(own)) {
      if (!schema.tables[name]?.object) rows[name] = list;
    }
    for (const [name, binding] of Object.entries(readable)) {
      const list = sharedRows.get(sharedKey(binding));
      if (list) rows[name] = list;
    }
    return rows;
  }
  // Action audit log: entries per app, and per shared record the entries that
  // touched it, so a record's history reads across apps.
  const activity = new Map(), recordRefs = new Map();
  function appendActivity(entry, refs) {
    const list = activity.get(entry.app) || [];
    const n = list.length + 1;
    list.push({ ...entry, n });
    activity.set(entry.app, list);
    for (const ref of refs) {
      const k = ref.store + ':' + ref.object + ':' + ref.id;
      recordRefs.set(k, [...(recordRefs.get(k) || []), { app: entry.app, n }]);
    }
  }
  const hands = new Map(), handWrites = new Map();
  const embedReplays = new Map(), embedSessions = new Map();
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
    liveRate,
    create(app) {
      const store = checkOwner(app.bindings, app.workspace || '');
      if (apps.has(app.id) || grants.has(app.grant)) return false;
      claimOwner(store, app.workspace || '');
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
      // Closing drops the app's object bindings. The object rows stay.
      const { grant, snapshot, bindings, ...app } = apps.get(id);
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
    // Row scoping, the same shape as DynamoDB (docs/row-scoping.md).
    scopeFor(app, schema, viewer) {
      if (viewer === 'owner') return null;
      if (viewer !== 'link' && !(viewer && typeof viewer.email === 'string')) throw live.fail(500, 'Could not complete this request.');
      const rule = tables.parseRule(app.rowRule);
      let companies = [];
      if (rule && rule.by === 'company' && rule.contacts?.store && viewer.email && app.workspace &&
          storeOwners.get(rule.contacts.store) === app.workspace) {
        companies = tables.companiesOf(rule, viewer.email, sharedRows.get(rule.contacts.store + ':' + rule.contacts.object));
      }
      if (rule && rule.by === 'company' && viewer && typeof viewer.company === 'string' &&
          viewer.company.trim() && !companies.some(c => c.toLowerCase() === viewer.company.trim().toLowerCase())) {
        companies = [...companies, viewer.company.trim()];
      }
      return tables.scopeFilters(rule, viewer, schema, companies, tables.parseLocked(app.lockedContacts));
    },
    setEmbedAuth(app, text, now) {
      const current = apps.get(app.id);
      if (!current || current.closedAt !== null || current.deadline <= now) return false;
      const next = { ...current };
      if (text) next.embedAuth = text; else delete next.embedAuth;
      apps.set(app.id, next);
      return true;
    },
    setEmbedOrigins(app, embed, now) {
      const current = apps.get(app.id);
      if (!current || current.closedAt !== null || current.deadline <= now) return false;
      const next = { ...current };
      if (embed) next.embed = embed; else delete next.embed;
      apps.set(app.id, next);
      return true;
    },
    embedReplay(appId, jti, expires, now) {
      for (const [key, until] of embedReplays) {
        if (until <= now) embedReplays.delete(key);
      }
      const key = appId + ':' + jti;
      if (embedReplays.has(key)) return false;
      embedReplays.set(key, expires * 1000);
      return true;
    },
    embedSessionPut(appId, digestHex, data, expires, now) {
      for (const [key, session] of embedSessions) {
        if (session.expires <= now) embedSessions.delete(key);
      }
      embedSessions.set(digestHex, { app: appId, data, expires });
    },
    embedSessionGet(appId, digestHex, now) {
      const session = embedSessions.get(digestHex);
      if (!session || session.app !== appId || session.expires <= now) return null;
      return session.data;
    },
    setRowRule(app, text, now, locked) {
      const current = apps.get(app.id);
      if (!current || current.closedAt !== null || current.deadline <= now) return false;
      const next = { ...current };
      if (text) next.rowRule = text; else delete next.rowRule;
      if (locked !== undefined) {
        if (locked) next.lockedContacts = locked; else delete next.lockedContacts;
      }
      apps.set(app.id, next);
      return true;
    },
    setMadeWith(app, value, now) {
      const current = apps.get(app.id);
      if (!current || current.closedAt !== null || current.deadline <= now) return false;
      apps.set(app.id, { ...current, madeWith: value });
      return true;
    },
    setGuestData(app, text, now, expected) {
      const current = apps.get(app.id);
      if (expected && current?.guestData !== expected) return false;
      if (!current || current.closedAt !== null || current.deadline <= now) return false;
      const next = { ...current };
      if (text) next.guestData = text; else delete next.guestData;
      apps.set(app.id, next);
      return true;
    },
    async guestList(appId, email) {
      return [...guestConns.values()].filter(c => c.app === appId && c.email === email)
        .sort((a, b) => a.created - b.created).map(c => ({ ...c }));
    },
    async guestReplace(app, schema, table, email, source, entry, data, kind, now) {
      activeApp(app.id, app.grant, now);
      const k = app.id + ':' + email + ':' + source;
      const existing = guestConns.get(k);
      if (kind === 'refreshed' && (!existing || existing.cid !== entry.cid)) throw guestdata.fail(404, 'Record not found.');
      const own = { ...(tableRows.get(app.id) || {}) };
      const done = guestdata.replaced(own[table] || [], existing?.rowIds || [], data, tableSeqs.get(app.id) || 0);
      own[table] = done.rows;
      if (guestdata.bytesOf(own) > tables.LIMITS.bytes) throw guestdata.fail(429, 'This app has reached its 3 MB row limit.');
      tableRows.set(app.id, own);
      tableSeqs.set(app.id, done.seq);
      tableVersions.set(app.id, (tableVersions.get(app.id) || 0) + 1);
      const conn = { cid: existing?.cid || entry.cid, app: app.id, email, source, table, label: entry.label,
        sealed: entry.sealed, rows: data.length, rowIds: done.added.map(r => r.id),
        created: existing?.created || now, updated: now };
      guestConns.set(k, conn);
      return { ...conn };
    },
    async guestDrop(app, schema, email, cid, now) {
      activeApp(app.id, app.grant, now);
      const found = [...guestConns.entries()].find(([, c]) => c.app === app.id && c.email === email && c.cid === cid);
      if (!found) return null;
      const [k, conn] = found;
      const table = conn.table;
      const own = { ...(tableRows.get(app.id) || {}) };
      if (table && own[table] && !schema.tables[table]?.object) {
        const drop = new Set(conn.rowIds);
        own[table] = own[table].filter(row => !drop.has(row.id));
        tableRows.set(app.id, own);
        tableVersions.set(app.id, (tableVersions.get(app.id) || 0) + 1);
      }
      guestConns.delete(k);
      return { ...conn };
    },
    async guestEvent(appId, event) {
      const list = guestEvents.get(appId) || [];
      list.push(event);
      guestEvents.set(appId, list.slice(-200));
    },
    async guestEvents(appId) {
      return [...(guestEvents.get(appId) || [])].reverse();
    },
    async guestPurge(appId) {
      for (const [k, c] of guestConns) if (c.app === appId) guestConns.delete(k);
    },
    // Test view only: every stored connection with its sealed value.
    guestStored() {
      return [...guestConns.values()].map(c => ({ ...c }));
    },
    async tableList(app, schema, table, now, viewer) {
      activeApp(app.id, app.grant, now);
      liveRate('table', app.id, 300, now, 'Too many table reads. Wait a few seconds and try again.');
      const bindings = tables.appBindings(app, schema);
      if (Object.hasOwn(schema.tables, table)) tables.bindingFor(schema, bindings, table, false);
      const readable = tables.readableBindings(schema, bindings);
      const only = Object.hasOwn(readable, table) ? { [table]: readable[table] } : {};
      const scope = this.scopeFor(app, schema, viewer);
      const filter = scope ? scope[table] : null;
      const merged = tables.tableRows(schema, table, loadRows(app, schema, only), bindings.tables[table], filter);
      return tables.presentRows(schema, table, merged);
    },
    async tableFn(app, schema, functions, name, input, owner, now, opts = {}) {
      activeApp(app.id, app.grant, now);
      liveRate('fn', app.id, 120, now, 'Too many function calls. Wait a few seconds and try again.');
      const caller = tables.cleanCaller(opts.caller, owner);
      const fn = Object.hasOwn(functions, name) ? functions[name] : null;
      const why = typeof opts.reason === 'string' ? opts.reason.trim() : null;
      const audit = (changes, error, refs = []) => {
        if (fn) appendActivity(tables.auditEntry({ app: app.id, name, fn, caller, reason: why, changes, error, at: now }), refs);
      };
      try {
        const done = await this.tableFnRun(app, schema, functions, name, input, owner, now, caller, opts);
        audit(done.changes, null, done.refs);
        return done.value;
      } catch (error) {
        audit([], error?.message || 'The function failed.');
        throw error;
      }
    },
    async tableFnRun(app, schema, functions, name, input, owner, now, caller, opts) {
      const bindings = tables.appBindings(app, schema);
      const readable = tables.readableBindings(schema, bindings);
      const scope = this.scopeFor(app, schema, opts.viewer);
      // Same shape as DynamoDB: read versions, run, and write only if no other
      // call changed the app's rows or a touched object in between.
      for (let attempt = 0; attempt < 3; attempt++) {
        const ownVersion = tableVersions.get(app.id) || 0;
        const versions = {};
        const bound = { on: bindings.on, tables: {} };
        for (const [table, binding] of Object.entries(readable)) {
          versions[table] = sharedVersions.get(sharedKey(binding)) || 0;
          bound.tables[table] = { ...binding, seq: sharedSeqs.get(sharedKey(binding)) || 0 };
        }
        const rows = loadRows(app, schema, readable);
        const seq = tableSeqs.get(app.id) || 0;
        const result = await tables.callFunction({ schema, functions, name, input, rows, seq, owner, bound, caller,
          app: app.id, reason: opts.reason, confirmed: opts.confirmed, scope });
        const touched = Object.keys(readable).filter(table =>
          JSON.stringify(rows[table] || []) !== JSON.stringify(result.rows[table] || []));
        for (const table of touched) {
          if (readable[table].mode !== 'write') throw live.fail(403, 'This app may only read this map object.');
        }
        const stale = (tableVersions.get(app.id) || 0) !== ownVersion || touched.some(table =>
          (sharedVersions.get(sharedKey(readable[table])) || 0) !== versions[table]);
        if (stale) continue;
        const own = { ...(tableRows.get(app.id) || {}) };
        for (const [table, list] of Object.entries(result.rows)) {
          if (!schema.tables[table]?.object) own[table] = list;
        }
        for (const table of Object.keys(own)) {
          if (!schema.tables[table]?.object && !Object.hasOwn(result.rows, table)) delete own[table];
        }
        tableRows.set(app.id, own);
        tableSeqs.set(app.id, result.seq);
        tableVersions.set(app.id, ownVersion + 1);
        for (const table of touched) {
          const k = sharedKey(readable[table]);
          sharedRows.set(k, result.rows[table] || []);
          sharedSeqs.set(k, Math.max(sharedSeqs.get(k) || 0, result.seqs?.[table] || 0));
          sharedVersions.set(k, versions[table] + 1);
        }
        const refs = result.changes.filter(change => readable[change.table])
          .map(change => ({ store: readable[change.table].store, object: readable[change.table].object, id: change.id }));
        return { value: result.value, changes: result.changes, refs };
      }
      throw live.fail(409, 'The app changed. Try again.');
    },
    // Newest first. Never more than 200 per read.
    appendActivity(entry, now, onceForMs) {
      if (onceForMs && activity.get(entry.app)?.some(e => e.action === entry.action &&
          e.caller === entry.caller && e.at > now - onceForMs)) return;
      appendActivity(entry, []);
    },
    async activity(appId, limit = 100) {
      return [...(activity.get(appId) || [])].reverse().slice(0, Math.min(limit, 200));
    },
    async recordHistory(storeId, object, id, limit = 100) {
      const refs = recordRefs.get(storeId + ':' + object + ':' + id) || [];
      const out = [];
      for (const ref of [...refs].reverse()) {
        const entry = (activity.get(ref.app) || [])[ref.n - 1];
        if (entry) out.push(entry);
        if (out.length >= Math.min(limit, 200)) break;
      }
      return out;
    },
    setBindings(app, text, owner, now) {
      const current = apps.get(app.id);
      if (!current || current.closedAt !== null || current.deadline <= now ||
          (Number(current.release) || 0) !== (Number(app.release) || 0)) return false;
      const store = checkOwner(text, owner);
      claimOwner(store, owner);
      const next = { ...current };
      if (text) next.bindings = text; else delete next.bindings;
      apps.set(app.id, next);
      return true;
    },
    sharedRows(store, object) {
      return sharedRows.get(store + ':' + object) || [];
    },
    storeCounts(store, objects) {
      const counts = {};
      for (const object of objects) counts[object] = (sharedRows.get(store + ':' + object) || []).length;
      return counts;
    },
    release(app, snapshot, steps, aiLimit, assistant, embed, release, now, marks, bindings, madeWith) {
      const current = apps.get(app.id);
      if (!current || current.closedAt !== null || current.deadline <= now) return false;
      if ((Number(current.release) || 0) + 1 !== release) return false;
      const store = bindings?.text ? checkOwner(bindings.text, bindings.owner) : null;
      claimOwner(store, bindings?.owner);
      const next = { ...current, snapshot, release, steps, aiLimit };
      if (madeWith !== undefined) next.madeWith = madeWith;
      if (bindings) {
        if (bindings.text) next.bindings = bindings.text; else delete next.bindings;
      }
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
