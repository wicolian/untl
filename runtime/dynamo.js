'use strict';

const {
  DynamoDBClient, GetItemCommand, BatchGetItemCommand, TransactWriteItemsCommand, UpdateItemCommand,
  DeleteItemCommand, PutItemCommand,
} = require('@aws-sdk/client-dynamodb');
const { createHash, randomBytes } = require('node:crypto');
const live = require('./live');
const tablesLib = require('./tables');
const guestdata = require('./guestdata');

const { marshall, unmarshall } = require('@aws-sdk/util-dynamodb');
const key = id => ({ id: { S: id } });
const digest = value => createHash('sha256').update(value).digest('hex');
const siteCodeKey = (app, email) => 'sitecode:' + app + ':' + digest(email);
const conditional = error => error.name === 'ConditionalCheckFailedException';

function record(item) {
  return item ? { closedAt: null, ...unmarshall(item) } : null;
}
const cancelled = error => error.name === 'TransactionCanceledException';
const BUSY = new Set(['TransactionConflictException', 'TransactionConflict', 'ThrottlingException',
  'ThrottlingError', 'ProvisionedThroughputExceededException', 'ProvisionedThroughputExceeded']);
// The page code has its own item. Every guest write checks the app item and pays
// for its full size, so that item must stay small. A page item never changes: a
// release writes a new one and removes the old one in the same transaction.
const pageKey = app => 'page:' + app.id + ':' + (Number(app.release) || 0);
function reason(error, index) {
  return error?.CancellationReasons?.[index]?.Code === 'ConditionalCheckFailed';
}

function dynamo(TableName) {
  // Do not replay a write with an old deadline check after SDK backoff.
  const db = new DynamoDBClient({ maxAttempts: 1 });
  // DynamoDB refuses a write while another transaction holds the same item, or
  // while one item takes more writes than it may, and applies nothing. When many
  // guests write at once that is normal, so wait a few milliseconds, at most
  // half a second in total, and send it again.
  const client = {
    async send(command) {
      for (let i = 1; ; i++) {
        try {
          return await db.send(command);
        } catch (error) {
          const codes = (error.CancellationReasons || []).map(r => r?.Code);
          const busy = BUSY.has(error.name) ||
            (cancelled(error) && codes.some(code => BUSY.has(code)) && !codes.includes('ConditionalCheckFailed'));
          if (!busy || i === 8) throw error;
          await new Promise(done => setTimeout(done, 5 + Math.random() * 15 * i));
        }
      }
    },
  };
  async function get(id) {
    const result = await client.send(new GetItemCommand({ TableName, Key: key(id), ConsistentRead: true }));
    return result.Item;
  }
  const transact = items => client.send(new TransactWriteItemsCommand({ TransactItems: items }));
  const dropPage = app => ({ Delete: { TableName, Key: key(pageKey(app)) } });
  const pages = new Map();
  async function pageOf(app) {
    const name = pageKey(app);
    if (!pages.has(name)) {
      const code = (await get(name))?.code?.S;
      if (code === undefined) return undefined;
      if (pages.size >= 8) pages.delete(pages.keys().next().value);
      pages.set(name, code);
    }
    return pages.get(name);
  }

  const tableMetaKey = appId => 'tblmeta:' + appId;
  const tableIndexKey = (appId, table) => 'tblidx:' + appId + ':' + table;
  const tableRowKey = (appId, table, id) => 'row:' + appId + ':' + table + ':' + id;
  const guestConnKey = (appId, email, source) => 'gconn:' + appId + ':' + digest(email) + ':' + source;
  const guestIndexKey = appId => 'gconns:' + appId;
  const guestEventsKey = appId => 'gevents:' + appId;
  const guestConnOf = item => guestConnValue(item ? unmarshall(item) : null);
  function guestConnValue(value) {
    if (!value) return null;
    let rowIds = [];
    try { rowIds = JSON.parse(value.rowIds || '[]'); } catch { rowIds = []; }
    return { cid: value.cid, app: value.app, email: value.email, source: value.source, table: value.table || '',
      label: value.label || '',
      sealed: value.sealed || '', rows: Number(value.rows) || 0, rowIds, created: Number(value.created) || 0,
      updated: Number(value.updated) || 0 };
  }
  // At most 25 writes a request; ask again for what DynamoDB left unprocessed.
  // Many single puts and deletes, a few at a time. Single calls, not
  // BatchWriteItem, so the runtime role needs no new permission.
  async function batchWrite(requests) {
    let next = 0;
    const one = async () => {
      while (next < requests.length) {
        const request = requests[next++];
        if (request.PutRequest) await client.send(new PutItemCommand({ TableName, Item: request.PutRequest.Item }));
        else await client.send(new DeleteItemCommand({ TableName, Key: request.DeleteRequest.Key }));
      }
    };
    await Promise.all(Array.from({ length: Math.min(32, requests.length) }, one));
  }
  const appLive = (appId, now) => ({ ConditionCheck: {
    TableName, Key: key(appId),
    ConditionExpression: 'attribute_exists(id) AND attribute_not_exists(#closed) AND #deadline > :now',
    ExpressionAttributeNames: { '#closed': 'closedAt', '#deadline': 'deadline' },
    ExpressionAttributeValues: marshall({ ':now': now }),
  } });
  function metaWrite(appId, meta, seq, bytes, purgeAt) {
    return meta.exists
      ? { Update: {
        TableName, Key: key(tableMetaKey(appId)), ConditionExpression: '#v = :v',
        UpdateExpression: 'SET seq = :seq, bytes = :bytes, #v = :nextv, purgeAt = :purge',
        ExpressionAttributeNames: { '#v': 'v' },
        ExpressionAttributeValues: marshall({ ':v': meta.v, ':seq': seq, ':bytes': bytes, ':nextv': meta.v + 1,
          ':purge': purgeAt }),
      } }
      : { Put: { TableName, Item: marshall({ id: tableMetaKey(appId), seq, bytes, v: 1, purgeAt }),
        ConditionExpression: 'attribute_not_exists(id)' } };
  }
  async function tableMeta(appId) {
    const item = await get(tableMetaKey(appId));
    if (!item) return { seq: 0, bytes: 0, v: 0, exists: false };
    const value = unmarshall(item);
    return { seq: Number(value.seq) || 0, bytes: Number(value.bytes) || 0, v: Number(value.v) || 0, exists: true };
  }
  // Shared map objects: one meta, one index and one item per row for each object
  // of a workspace store. Keyed by store and object, never by app, and never given
  // a purge date, so closing, deleting or expiring an app leaves them.
  // Action audit log, in the same key style as the app's rows: a counter per
  // app, one item per entry, and per shared record the entries that touched it.
  const actMetaKey = appId => 'actmeta:' + appId;
  const actKey = (appId, n) => 'act:' + appId + ':' + n;
  const recordRefsKey = (store, object, id) => 'srefs:' + store + ':' + object + ':' + id;
  const AUDIT_KEEP_SECONDS = 365 * 86400;
  async function actMeta(appId) {
    const item = await get(actMetaKey(appId));
    return item ? Number(unmarshall(item).n) || 0 : 0;
  }
  // The two writes that append entry n: the counter moves only from n - 1.
  function activityItems(entry, n, now) {
    return [
      { Update: {
        TableName, Key: key(actMetaKey(entry.app)),
        ConditionExpression: n === 1 ? 'attribute_not_exists(id)' : '#n = :prev',
        UpdateExpression: 'SET #n = :n',
        ExpressionAttributeNames: { '#n': 'n' },
        ExpressionAttributeValues: marshall(n === 1 ? { ':n': n } : { ':n': n, ':prev': n - 1 }),
      } },
      { Put: {
        TableName, ConditionExpression: 'attribute_not_exists(id)',
        Item: marshall({ id: actKey(entry.app, n), app: entry.app, n, at: entry.at,
          entry: JSON.stringify({ ...entry, n }), purgeAt: Math.ceil(now / 1000) + AUDIT_KEEP_SECONDS }),
      } },
    ];
  }
  async function batchGet(names) {
    const found = new Map();
    for (let i = 0; i < names.length; i += 100) {
      let pending = names.slice(i, i + 100).map(name => key(name));
      for (let round = 0; pending.length && round < 5; round++) {
        const reply = await client.send(new BatchGetItemCommand({
          RequestItems: { [TableName]: { Keys: pending, ConsistentRead: true } },
        }));
        for (const item of (reply.Responses?.[TableName] || [])) {
          const value = unmarshall(item);
          found.set(value.id, value);
        }
        pending = reply.UnprocessedKeys?.[TableName]?.Keys || [];
        if (pending.length) await new Promise(done => setTimeout(done, 20 * (round + 1)));
      }
    }
    return found;
  }
  function entryOf(item) {
    try { return item ? JSON.parse(item.entry) : null; } catch { return null; }
  }
  const sharedMetaKey = (store, object) => 'smeta:' + store + ':' + object;
  const sharedIndexKey = (store, object) => 'sidx:' + store + ':' + object;
  const sharedRowKey = (store, object, id) => 'srow:' + store + ':' + object + ':' + id;
  // A store belongs to the first workspace that binds an app to it. Every later
  // binding write checks this item in the same transaction, so an app of
  // workspace X can never be bound to the store of workspace Y, whatever it sends.
  const storeOwnerKey = store => 'sowner:' + store;
  function storeOwnerItem(text, owner) {
    let store = null;
    try { store = Object.values(JSON.parse(text).tables || {})[0]?.store || null; } catch { store = null; }
    if (!store) return null;
    if (!owner) throw live.fail(400, tablesLib.NO_WORKSPACE);
    return { Put: { TableName, Item: marshall({ id: storeOwnerKey(store), store, owner }),
      ConditionExpression: 'attribute_not_exists(id) OR #owner = :owner',
      ExpressionAttributeNames: { '#owner': 'owner' }, ExpressionAttributeValues: marshall({ ':owner': owner }) } };
  }
  const OTHER_WORKSPACE = 'This map object belongs to another workspace.';
  async function sharedMeta(store, object) {
    const item = await get(sharedMetaKey(store, object));
    if (!item) return { seq: 0, bytes: 0, rows: 0, v: 0, exists: false };
    const value = unmarshall(item);
    return { seq: Number(value.seq) || 0, bytes: Number(value.bytes) || 0, rows: Number(value.rows) || 0,
      v: Number(value.v) || 0, exists: true };
  }
  async function indexAt(name) {
    const item = await get(name);
    if (!item || !item.ids || typeof item.ids.S !== 'string') return {};
    try {
      const parsed = JSON.parse(item.ids.S);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  async function tableIndex(appId, table) {
    const item = await get(tableIndexKey(appId, table));
    if (!item || !item.ids || typeof item.ids.S !== 'string') return {};
    try {
      const parsed = JSON.parse(item.ids.S);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  // Own tables load from the app's keys. A bound table loads only when this call
  // may read it, from its object's keys, under the app's table name.
  async function loadTableRows(app, schema, readable = {}, only = null) {
    const rows = {};
    const keys = [];
    for (const [table, spec] of Object.entries(schema.tables)) {
      if (spec.object || (only !== null && table !== only)) continue;
      const ids = await tableIndex(app.id, table);
      for (const id of Object.keys(ids)) keys.push({ table, id, name: tableRowKey(app.id, table, id) });
    }
    for (const [table, binding] of Object.entries(readable)) {
      const ids = await indexAt(sharedIndexKey(binding.store, binding.object));
      for (const id of Object.keys(ids)) {
        keys.push({ table, id, name: sharedRowKey(binding.store, binding.object, id) });
      }
    }
    const tableOf = new Map(keys.map(k => [k.name, k.table]));
    for (let i = 0; i < keys.length; i += 100) {
      let pending = keys.slice(i, i + 100).map(k => key(k.name));
      // BatchGetItem may return some keys unprocessed under load; ask again for those.
      for (let round = 0; pending.length && round < 5; round++) {
        const reply = await client.send(new BatchGetItemCommand({
          RequestItems: { [TableName]: { Keys: pending, ConsistentRead: true } },
        }));
        for (const item of (reply.Responses?.[TableName] || [])) {
          const value = unmarshall(item);
          let data = {};
          try { data = JSON.parse(value.data || '{}'); } catch { data = {}; }
          const tbl = tableOf.get(value.id);
          const rowid = typeof value.rowid === 'string' ? value.rowid : '';
          if (!tbl || !rowid) continue;
          if (!rows[tbl]) rows[tbl] = [];
          rows[tbl].push({ id: rowid, seq: Number(value.seq) || 0, data });
        }
        pending = reply.UnprocessedKeys?.[TableName]?.Keys || [];
        if (pending.length) await new Promise(done => setTimeout(done, 20 * (round + 1)));
      }
      if (pending.length) throw live.fail(503, 'The app is busy. Try again.');
    }
    for (const list of Object.values(rows)) list.sort((a, b) => a.seq - b.seq);
    return rows;
  }
  // One transaction for every change of one call. The app's own meta and each
  // touched object's meta carry a version check, so a call that read old rows
  // (and so may have passed a unique check that no longer holds) changes nothing.
  async function saveTableRows(app, schema, oldRows, newRows, nextSeq, now, meta, readable = {}, sharedMetas = {},
    sharedSeqs = {}, audit = null) {
    const before = new Map(), after = new Map();
    for (const [table, list] of Object.entries(oldRows || {})) {
      for (const row of list) before.set(table + ':' + row.id, { table, row });
    }
    for (const [table, list] of Object.entries(newRows || {})) {
      for (const row of list) after.set(table + ':' + row.id, { table, row });
    }
    const changes = [];
    const touched = new Set();
    for (const [k, entry] of after) {
      const prev = before.get(k);
      if (!prev || JSON.stringify(prev.row.data) !== JSON.stringify(entry.row.data)) {
        changes.push({ kind: 'put', ...entry });
        touched.add(entry.table);
      }
    }
    for (const [k, entry] of before) {
      if (!after.has(k)) {
        changes.push({ kind: 'delete', ...entry });
        touched.add(entry.table);
      }
    }
    if (changes.length > 80) {
      throw live.fail(422, 'Too many rows changed in one call. Split the work into smaller calls.');
    }
    const bound = name => !!schema.tables[name]?.object;
    for (const table of touched) {
      // The engine refuses writes it may not make; this is the last line.
      if (bound(table) && (!readable[table] || readable[table].mode !== 'write')) {
        throw live.fail(403, 'This app may only read this map object.');
      }
    }
    let bytes = 0;
    for (const entry of after.values()) {
      if (!bound(entry.table)) bytes += Buffer.byteLength(JSON.stringify(entry.row.data));
    }
    const purgeAt = app.purgeAt || Math.ceil(app.deadline / 1000) + 30 * 86400;
    const items = [];
    if (meta.exists) {
      items.push({ Update: {
        TableName, Key: key(tableMetaKey(app.id)),
        ConditionExpression: '#v = :v',
        UpdateExpression: 'SET seq = :seq, bytes = :bytes, #v = :nextv, purgeAt = :purge',
        ExpressionAttributeNames: { '#v': 'v' },
        ExpressionAttributeValues: marshall({ ':v': meta.v, ':seq': nextSeq, ':bytes': bytes, ':nextv': meta.v + 1, ':purge': purgeAt }),
      } });
    } else {
      items.push({ Put: {
        TableName,
        Item: marshall({ id: tableMetaKey(app.id), seq: nextSeq, bytes, v: 1, purgeAt }),
        ConditionExpression: 'attribute_not_exists(id)',
      } });
    }
    for (const table of touched) {
      if (!bound(table)) continue;
      const { store, object } = readable[table];
      const shared = sharedMetas[table];
      const list = newRows[table] || [];
      let objectBytes = 0;
      for (const row of list) objectBytes += Buffer.byteLength(JSON.stringify(row.data));
      const seq = Math.max(Number(sharedSeqs[table]) || 0, shared.seq);
      if (shared.exists) {
        items.push({ Update: {
          TableName, Key: key(sharedMetaKey(store, object)),
          ConditionExpression: '#v = :v',
          UpdateExpression: 'SET seq = :seq, bytes = :bytes, #rows = :rows, #v = :nextv, updated = :now',
          ExpressionAttributeNames: { '#v': 'v', '#rows': 'rows' },
          ExpressionAttributeValues: marshall({ ':v': shared.v, ':seq': seq, ':bytes': objectBytes,
            ':rows': list.length, ':nextv': shared.v + 1, ':now': now }),
        } });
      } else {
        items.push({ Put: {
          TableName, ConditionExpression: 'attribute_not_exists(id)',
          Item: marshall({ id: sharedMetaKey(store, object), store, object, seq, bytes: objectBytes,
            rows: list.length, v: 1, updated: now }),
        } });
      }
    }
    for (const change of changes) {
      const shared = bound(change.table) ? readable[change.table] : null;
      const name = shared
        ? sharedRowKey(shared.store, shared.object, change.row.id)
        : tableRowKey(app.id, change.table, change.row.id);
      if (change.kind === 'put') {
        items.push({ Put: { TableName, Item: marshall(shared
          ? { id: name, object: shared.object, rowid: change.row.id, seq: change.row.seq,
            data: JSON.stringify(change.row.data), updated: now, by: app.id }
          : { id: name, tbl: change.table, rowid: change.row.id, seq: change.row.seq,
            data: JSON.stringify(change.row.data), updated: now, purgeAt }) } });
      } else {
        items.push({ Delete: { TableName, Key: key(name) } });
      }
    }
    for (const table of touched) {
      const ids = {};
      for (const row of (newRows[table] || [])) ids[row.id] = row.seq;
      const shared = bound(table) ? readable[table] : null;
      items.push({ Put: { TableName, Item: marshall(shared
        ? { id: sharedIndexKey(shared.store, shared.object), ids: JSON.stringify(ids) }
        : { id: tableIndexKey(app.id, table), ids: JSON.stringify(ids), purgeAt }) } });
    }
    // The audit entry commits with the rows: a call that changed rows always has its entry.
    if (audit) items.push(...activityItems(audit.entry, audit.n, now));
    try {
      await transact(items);
    } catch (error) {
      if (cancelled(error) && (error.CancellationReasons || []).some(r => r?.Code === 'ConditionalCheckFailed')) {
        throw live.fail(409, 'The app changed. Try again.');
      }
      throw error;
    }
  }

  return {
    async create(app) {
      const expiry = Math.ceil(app.deadline / 1000);
      // The lookup has no authority by itself. The app must still hold the grant.
      const lookup = marshall({ id: app.grant, appId: app.id, purgeAt: expiry });
      const purgeAt = expiry + 30 * 86400;
      const item = marshall({
        id: app.id, grant: app.grant, deadline: app.deadline, version: 0,
        state: app.state, purgeAt,
        ...(app.steps?.length || app.assistant ? { steps: app.steps || [], aiLimit: app.aiLimit || 200 } : {}),
        ...(app.workspace ? { workspace: app.workspace } : {}),
        ...(app.demo !== undefined ? { demo: app.demo } : {}),
        ...(app.assistant ? { assistant: app.assistant } : {}),
        ...(app.embed ? { embed: app.embed } : {}),
        ...(app.voice ? { voice: true } : {}),
        ...(typeof app.madeWith === 'boolean' ? { madeWith: app.madeWith } : {}),
        ...(app.requireSignIn ? { requireSignIn: true } : {}),
        ...(app.rowRule ? { rowRule: app.rowRule } : {}),
        ...(app.lockedContacts ? { lockedContacts: app.lockedContacts } : {}),
        ...(app.bindings ? { bindings: app.bindings } : {}),
      });
      const code = marshall({ id: pageKey(app), code: app.snapshot, purgeAt });
      const writes = [lookup, item, code].map(Item => ({
        Put: { TableName, Item, ConditionExpression: 'attribute_not_exists(id)' },
      }));
      writes.push({ Put: { TableName, ConditionExpression: 'attribute_not_exists(id)',
        Item: marshall({ id: 'recs:' + app.id, seq: 0, count: 0, rev: 0, pageRevs: {}, bytes: 0,
          used: 0, calls: 0, tokens: 0, cost: 0, failed: 0, reports: {}, claims: {}, purgeAt }) } });
      const owner = app.bindings ? storeOwnerItem(app.bindings, app.workspace || '') : null;
      if (owner) writes.push(owner);
      try {
        await client.send(new TransactWriteItemsCommand({ TransactItems: writes }));
        return true;
      } catch (error) {
        if (owner && cancelled(error) && reason(error, writes.length - 1)) throw live.fail(403, OTHER_WORKSPACE);
        if (error.name === 'TransactionCanceledException' &&
            error.CancellationReasons?.some(reason => reason.Code === 'ConditionalCheckFailed')) return false;
        throw error;
      }
    },

    async resolve(grant) {
      return (await get(grant))?.appId?.S;
    },

    async read(id) {
      for (let attempt = 1; ; attempt++) {
        const app = record(await get(id));
        // Apps from before this split still hold the code. A closed app has none.
        if (!app || app.snapshot !== undefined || app.closedAt !== null) return app;
        const snapshot = await pageOf(app);
        if (snapshot !== undefined) return { ...app, snapshot };
        // A release or a close moved it between the two reads.
        if (attempt === 3) return app;
      }
    },

    async close(id, at) {
      // This touches neither state nor version, so a save that committed first stays.
      for (let attempt = 1; ; attempt++) {
        const app = record(await get(id));
        try {
          await transact([
            { Update: { TableName, Key: key(id),
              ConditionExpression: 'attribute_exists(id) AND (attribute_not_exists(#r) OR #r = :release)',
              // Closing drops the app's object bindings. The object rows stay.
              UpdateExpression: 'SET #closed = if_not_exists(#closed, :at) REMOVE #snapshot, #grant, bindings',
              ExpressionAttributeNames: { '#closed': 'closedAt', '#snapshot': 'snapshot', '#grant': 'grant', '#r': 'release' },
              ExpressionAttributeValues: marshall({ ':at': at, ':release': Number(app?.release) || 0 }) } },
            dropPage({ id, release: app?.release }),
          ]);
          return record(await get(id));
        } catch (error) {
          // A release won the race. Close that version.
          if (!cancelled(error) || !reason(error, 0) || !app || attempt === 4) throw error;
        }
      }
    },

    async deadline(app, at, now) {
      const expiry = Math.ceil(at / 1000);
      const purgeAt = expiry + 30 * 86400;
      const writes = [{
        Update: {
          TableName, Key: key(app.id),
          ConditionExpression: 'attribute_exists(id) AND attribute_not_exists(#closed) AND #deadline > :now',
          UpdateExpression: 'SET #deadline = :deadline, purgeAt = :purgeAt',
          ExpressionAttributeNames: { '#closed': 'closedAt', '#deadline': 'deadline' },
          ExpressionAttributeValues: marshall({ ':now': now, ':deadline': at, ':purgeAt': purgeAt }),
        },
      }];
      if (await get('recs:' + app.id)) writes.push({
        Update: {
          TableName, Key: key('recs:' + app.id),
          ConditionExpression: 'attribute_exists(id)',
          UpdateExpression: 'SET purgeAt = :purgeAt',
          ExpressionAttributeValues: marshall({ ':purgeAt': purgeAt }),
        },
      });
      const page = pageKey(app);
      if (await get(page)) writes.push({
        Update: {
          TableName, Key: key(page),
          ConditionExpression: 'attribute_exists(id)',
          UpdateExpression: 'SET purgeAt = :purgeAt',
          ExpressionAttributeValues: marshall({ ':purgeAt': purgeAt }),
        },
      });
      if (await get(app.grant)) writes.push({
        Update: {
          TableName, Key: key(app.grant),
          ConditionExpression: 'attribute_exists(id)',
          UpdateExpression: 'SET purgeAt = :expiry',
          ExpressionAttributeValues: marshall({ ':expiry': expiry }),
        },
      });
      // Fence the index against a concurrent connect/disconnect. Normally
      // the app and all its credentials change expiry in one transaction.
      const index = guestIndexKey(app.id);
      const keys = (await get(index))?.ks?.SS || [];
      writes.push({ Update: {
        TableName, Key: key(index),
        ConditionExpression: keys.length ? 'ks = :keys' : 'attribute_not_exists(ks)',
        UpdateExpression: 'SET purgeAt = :purge',
        ExpressionAttributeValues: { ':purge': { N: String(purgeAt) }, ...(keys.length ? { ':keys': { SS: keys } } : {}) },
      } });
      const update = name => ({ Update: {
        TableName, Key: key(name), ConditionExpression: 'attribute_exists(id)',
        UpdateExpression: 'SET purgeAt = :expiry', ExpressionAttributeValues: marshall({ ':expiry': expiry }),
      } });
      const remaining = keys.slice(100 - writes.length);
      writes.push(...keys.slice(0, 100 - writes.length).map(update));
      try {
        await transact(writes);
        // Larger sets need more than one transaction. Never recreate a
        // disconnected credential or overwrite a newer deadline.
        for (let i = 0; i < remaining.length; i += 99) {
          const liveKeys = await batchGet(remaining.slice(i, i + 99));
          if (!liveKeys.size) continue;
          await transact([{ ConditionCheck: {
            TableName, Key: key(app.id), ConditionExpression: '#deadline = :at AND attribute_not_exists(closedAt)',
            ExpressionAttributeNames: { '#deadline': 'deadline' }, ExpressionAttributeValues: marshall({ ':at': at }),
          } }, ...Array.from(liveKeys.keys(), update)]);
        }
        return true;
      } catch (error) {
        if (conditional(error) || cancelled(error)) return false;
        throw error;
      }
    },

    async purge(app) {
      await this.livePurge(app);
      // Keep only expiry and revision metadata for retry safety until TTL.
      await client.send(new UpdateItemCommand({
        TableName, Key: key(app.id),
        ConditionExpression: 'attribute_exists(#closed) AND #v=:version AND #deadline=:deadline',
        UpdateExpression: 'SET #state=:empty REMOVE #snapshot, #grant',
        ExpressionAttributeNames: {
          '#closed':'closedAt', '#v':'version', '#deadline':'deadline',
          '#state':'state', '#snapshot':'snapshot', '#grant':'grant',
        },
        ExpressionAttributeValues: marshall({
          ':version': app.version, ':deadline':app.deadline, ':empty':'{}',
        }),
      }));
    },

    async save(app, state, now, finish=false, track=true) {
      const times = track ? ', #first = if_not_exists(#first, :now), #last = :now' : '';
      try {
        const update = {
          TableName, Key: key(app.id),
          ConditionExpression: '#grant = :grant AND #deadline > :now AND attribute_not_exists(#closed) AND #v = :v' +
            (finish ? ' AND (attribute_not_exists(#r) OR #r = :release)' : ''),
          UpdateExpression: finish
            ? `SET #state = :state, #v = :next${times}, #closed = :now REMOVE #grant, #snapshot`
            : `SET #state = :state, #v = :next${times}`,
          ExpressionAttributeNames: {
            ...(finish ? {'#snapshot':'snapshot', '#r': 'release'} : {}),
            ...(track ? {'#first': 'firstSave', '#last': 'lastSave'} : {}),
            '#state': 'state', '#grant': 'grant', '#deadline': 'deadline', '#closed': 'closedAt', '#v': 'version',
          },
          ExpressionAttributeValues: marshall({
            ':grant': app.grant, ':now': now, ':v': app.version,
            ':next': app.version + 1, ':state': state,
            ...(finish ? { ':release': Number(app.release) || 0 } : {}),
          }),
        };
        if (finish) await transact([{ Update: update }, dropPage(app)]);
        else await client.send(new UpdateItemCommand(update));
        return true;
      } catch (error) {
        if (conditional(error) || (cancelled(error) && reason(error, 0))) return false;
        throw error;
      }
    },

    async liveRate(bucket, appId, limit, now, message) {
      const window = Math.floor(now / 10000);
      try {
        await client.send(new UpdateItemCommand({
          TableName, Key: key('rate:' + bucket + ':' + appId + ':' + window),
          ConditionExpression: 'attribute_not_exists(#n) OR #n < :limit',
          UpdateExpression: 'SET purgeAt = :ttl ADD #n :one',
          ExpressionAttributeNames: { '#n': 'n' },
          ExpressionAttributeValues: marshall({ ':limit': limit, ':one': 1, ':ttl': (window + 2) * 10 }),
        }));
      } catch (error) {
        if (conditional(error)) throw live.fail(429, message, 'live_rate');
        throw error;
      }
    },

    async liveHead(appId) {
      const item = await get('recs:' + appId);
      if (!item) return null;
      const value = unmarshall(item);
      return { ...live.emptyHead(), ...value,
        pageRevs: value.pageRevs || {}, reports: value.reports || {}, claims: value.claims || {} };
    },

    async livePage(appId, page) {
      const item = await get('recs:' + appId + ':' + page);
      if (!item) return null;
      const value = unmarshall(item);
      // DynamoDB maps are unordered. Keep the action response in the same
      // status-first form as the immediate result and the local runtime.
      for (const record of Object.values(value.records || {})) {
        for (const [action, result] of Object.entries(record.done || {})) {
          record.done[action] = { status: result.status, ...result };
        }
      }
      return { records: value.records || {} };
    },

    async liveAdd(app, fields, size, now) {
      await this.liveRate('rec', app.id, live.LIMITS.recordRate, now,
        'Too many record changes. Wait a few seconds and try again.');
      const head = await this.liveHead(app.id) || live.emptyHead();
      if ((head.count ?? head.seq) >= live.LIMITS.records) throw live.fail(429, 'This app has reached its 2,000 record limit.', 'live_limit');
      if (head.bytes + size > live.LIMITS.appBytes) throw live.fail(429, 'This app has reached its 3 MB record limit.', 'live_limit');
      const room = live.LIMITS.appBytes - size;
      let seq;
      try {
        const allocated = await client.send(new UpdateItemCommand({
          TableName, Key: key('recs:' + app.id),
          ConditionExpression: 'attribute_exists(id) AND (attribute_not_exists(seq) OR seq < :seqLimit) AND (attribute_not_exists(bytes) OR bytes <= :room)',
          UpdateExpression: 'SET seq = if_not_exists(seq, :zero) + :one',
          ExpressionAttributeValues: marshall({ ':seqLimit': live.LIMITS.records * 2, ':room': room, ':zero': 0, ':one': 1 }),
          ReturnValues: 'ALL_NEW',
        }));
        seq = Number(unmarshall(allocated.Attributes).seq);
      } catch (error) {
        if (conditional(error)) {
          const fresh = await this.liveHead(app.id) || live.emptyHead();
          if ((fresh.count ?? fresh.seq) >= live.LIMITS.records) throw live.fail(429, 'This app has reached its 2,000 record limit.', 'live_limit');
          if (fresh.bytes + size > live.LIMITS.appBytes) throw live.fail(429, 'This app has reached its 3 MB record limit.', 'live_limit');
          throw live.fail(409, 'The app changed. Try again.');
        }
        throw error;
      }
      const page = live.pageOf(seq);
      const id = live.recordId(seq);
      const record = { id, at: now, updated: now, v: 1, fields, ai: {} };
      const purgeAt = app.purgeAt || Math.ceil(app.deadline / 1000) + 30 * 86400;
      for (let attempt = 0; attempt < 4; attempt++) {
        const exists = (await this.livePage(app.id, page)) !== null;
        const items = [
          { ConditionCheck: { TableName, Key: key(app.id),
            ConditionExpression: '#grant = :grant AND #deadline > :now AND attribute_not_exists(#closed)',
            ExpressionAttributeNames: { '#grant': 'grant', '#deadline': 'deadline', '#closed': 'closedAt' },
            ExpressionAttributeValues: marshall({ ':grant': app.grant, ':now': now }) } },
          { Update: { TableName, Key: key('recs:' + app.id),
            ConditionExpression: 'attribute_not_exists(#count) OR #count < :limit',
            UpdateExpression: 'SET #rev = if_not_exists(#rev, :zero) + :one, #bytes = if_not_exists(#bytes, :zero) + :size, #count = if_not_exists(#count, :zero) + :one, #pageRevs.#p = if_not_exists(#pageRevs.#p, :zero) + :one',
            ExpressionAttributeNames: { '#rev': 'rev', '#bytes': 'bytes', '#count': 'count', '#pageRevs': 'pageRevs', '#p': String(page) },
            ExpressionAttributeValues: marshall({ ':zero': 0, ':one': 1, ':size': size, ':limit': live.LIMITS.records }) } },
        ];
        if (exists) {
          items.push({ Update: { TableName, Key: key('recs:' + app.id + ':' + page),
            UpdateExpression: 'SET #records.#rid = :rec, purgeAt = :purge',
            ExpressionAttributeNames: { '#records': 'records', '#rid': id },
            ExpressionAttributeValues: marshall({ ':rec': record, ':purge': purgeAt }) } });
        } else {
          items.push({ Put: { TableName, ConditionExpression: 'attribute_not_exists(id)',
            Item: marshall({ id: 'recs:' + app.id + ':' + page, records: { [id]: record }, purgeAt }) } });
        }
        try {
          await transact(items);
          return record;
        } catch (error) {
          if (!cancelled(error)) throw error;
          if (reason(error, 0)) throw live.fail(410, 'This app has closed.');
          if (reason(error, 1)) throw live.fail(429, 'This app has reached its 2,000 record limit.', 'live_limit');
          if (reason(error, 2)) continue;
          throw live.fail(409, 'The app changed. Try again.');
        }
      }
      throw live.fail(409, 'The app changed. Try again.');
    },

    async liveUpdate(app, id, patch, now) {
      await this.liveRate('rec', app.id, live.LIMITS.recordRate, now,
        'Too many record changes. Wait a few seconds and try again.');
      const seq = live.seqOf(id);
      if (!seq) throw live.fail(404, 'Record not found.');
      const page = live.pageOf(seq);
      for (let attempt = 0; attempt < 4; attempt++) {
        const data = await this.livePage(app.id, page);
        const record = data?.records?.[id];
        if (!record) throw live.fail(404, 'Record not found.');
        const merged = live.validateFields({ ...record.fields, ...patch });
        const delta = live.fieldBytes(merged) - live.fieldBytes(record.fields);
        const nextV = (record.v || 1) + 1;
        const room = delta > 0 ? live.LIMITS.appBytes - delta : live.LIMITS.appBytes;
        try {
          await transact([
            { ConditionCheck: { TableName, Key: key(app.id),
              ConditionExpression: '#grant = :grant AND #deadline > :now AND attribute_not_exists(#closed)',
              ExpressionAttributeNames: { '#grant': 'grant', '#deadline': 'deadline', '#closed': 'closedAt' },
              ExpressionAttributeValues: marshall({ ':grant': app.grant, ':now': now }) } },
            { Update: { TableName, Key: key('recs:' + app.id + ':' + page),
              ConditionExpression: 'attribute_exists(id) AND #records.#rid.#v = :v',
              UpdateExpression: 'SET #records.#rid.#fields = :fields, #records.#rid.#updated = :now, #records.#rid.#v = :nextv',
              ExpressionAttributeNames: { '#records': 'records', '#rid': id, '#fields': 'fields', '#updated': 'updated', '#v': 'v' },
              ExpressionAttributeValues: marshall({ ':v': record.v, ':fields': merged, ':now': now, ':nextv': nextV }) } },
            { Update: { TableName, Key: key('recs:' + app.id),
              ConditionExpression: 'attribute_not_exists(#bytes) OR #bytes <= :room',
              UpdateExpression: 'SET #rev = if_not_exists(#rev, :zero) + :one, #bytes = if_not_exists(#bytes, :zero) + :delta, #pageRevs.#p = if_not_exists(#pageRevs.#p, :zero) + :one',
              ExpressionAttributeNames: { '#rev': 'rev', '#bytes': 'bytes', '#pageRevs': 'pageRevs', '#p': String(page) },
              ExpressionAttributeValues: marshall({ ':zero': 0, ':one': 1, ':delta': delta, ':room': room }) } },
          ]);
          const fresh = await this.livePage(app.id, page);
          return fresh?.records?.[id] || { ...record, fields: merged, updated: now, v: nextV };
        } catch (error) {
          if (!cancelled(error)) throw error;
          if (reason(error, 0)) throw live.fail(410, 'This app has closed.');
          if (reason(error, 2)) throw live.fail(429, 'This app has reached its 3 MB record limit.', 'live_limit');
          if (!reason(error, 1)) throw live.fail(409, 'The app changed. Try again.');
        }
      }
      throw live.fail(409, 'The app changed. Try again.');
    },

    // Hands: the owner's private settings for an app's tools, never served to a guest.
    async handsGet(appId) {
      return (await get('hands:' + appId))?.text?.S || null;
    },
    async handsSet(appId, text) {
      await client.send(new PutItemCommand({ TableName,
        Item: marshall({ id: 'hands:' + appId, text, purgeAt: Math.ceil(Date.now() / 1000) + 400 * 86400 }) }));
    },
    // The write key is taken before the post, so a second call cannot post twice.
    async handsClaim(appId, writeKey, now) {
      try {
        await client.send(new PutItemCommand({ TableName,
          Item: marshall({ id: 'hw:' + appId + ':' + writeKey, status: 'running', at: now,
            purgeAt: Math.ceil(now / 1000) + 90 * 86400 }),
          ConditionExpression: 'attribute_not_exists(id) OR #s = :failed',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: marshall({ ':failed': 'failed' }) }));
        return null;
      } catch (error) {
        if (!conditional(error)) throw error;
        return (await get('hw:' + appId + ':' + writeKey))?.status?.S || 'running';
      }
    },
    async liveDone(app, id, action, entry, status, writeKey, now) {
      const seq = live.seqOf(id);
      if (!seq) throw live.fail(404, 'Record not found.');
      const page = live.pageOf(seq);
      const data = await this.livePage(app.id, page);
      const record = data?.records?.[id];
      if (!record) throw live.fail(404, 'Record not found.');
      const done = { ...(record.done || {}), [action]: entry };
      await transact([
        { Update: { TableName, Key: key('hw:' + app.id + ':' + writeKey),
          UpdateExpression: 'SET #s = :status, #at = :now',
          ExpressionAttributeNames: { '#s': 'status', '#at': 'at' },
          ExpressionAttributeValues: marshall({ ':status': status, ':now': now }) } },
        { Update: { TableName, Key: key('recs:' + app.id + ':' + page),
          ConditionExpression: 'attribute_exists(#records.#rid)',
          UpdateExpression: 'SET #records.#rid.#done = :done',
          ExpressionAttributeNames: { '#records': 'records', '#rid': id, '#done': 'done' },
          ExpressionAttributeValues: marshall({ ':done': done }) } },
        { Update: { TableName, Key: key('recs:' + app.id),
          UpdateExpression: 'SET #rev = if_not_exists(#rev, :zero) + :one, #pageRevs.#p = if_not_exists(#pageRevs.#p, :zero) + :one',
          ExpressionAttributeNames: { '#rev': 'rev', '#pageRevs': 'pageRevs', '#p': String(page) },
          ExpressionAttributeValues: marshall({ ':zero': 0, ':one': 1 }) } },
      ]);
      return { ...record, done };
    },

    async liveStepBegin(app, stepName, recordId, now, mark) {
      const steps = live.validateSteps(app.steps || []);
      const step = steps.find(s => s.name === stepName);
      if (!step) throw live.fail(400, 'This step is not in the app.');
      await this.liveRate('step', app.id, live.LIMITS.stepRate, now,
        'Too many AI step calls. Wait a few seconds and try again.');
      const head = await this.liveHead(app.id) || live.emptyHead();
      const limit = app.aiLimit || live.LIMITS.aiDefault;
      if (head.used >= limit) throw live.fail(429, 'This app has reached its AI step limit.', 'live_ai_limit');
      const base = { appId: app.id, step, steps, workspace: app.workspace || null, demo: app.demo === true };
      if (step.kind === 'record') {
        if (typeof recordId !== 'string' || !recordId) throw live.fail(400, 'Choose a record for this step.');
        const seq = live.seqOf(recordId);
        if (!seq) throw live.fail(404, 'Record not found.');
        const page = live.pageOf(seq);
        const data = await this.livePage(app.id, page);
        const record = data?.records?.[recordId];
        if (!record) throw live.fail(404, 'Record not found.');
        const forV = record.v;
        const claimKey = stepName + ':' + recordId;
        const claim = { u: now + live.LIMITS.claimMs, m: mark };
        try {
          await transact([
            { ConditionCheck: { TableName, Key: key(app.id),
              ConditionExpression: '#grant = :grant AND #deadline > :now AND attribute_not_exists(#closed)',
              ExpressionAttributeNames: { '#grant': 'grant', '#deadline': 'deadline', '#closed': 'closedAt' },
              ExpressionAttributeValues: marshall({ ':grant': app.grant, ':now': now }) } },
            { Update: { TableName, Key: key('recs:' + app.id),
              ConditionExpression: '(attribute_not_exists(#used) OR #used < :limit) AND (attribute_not_exists(#claims.#k) OR #claims.#k.#u <= :now)',
              UpdateExpression: 'SET #used = if_not_exists(#used, :zero) + :one, #rev = if_not_exists(#rev, :zero) + :one, #pageRevs.#p = if_not_exists(#pageRevs.#p, :zero) + :one, #claims.#k = :claim',
              ExpressionAttributeNames: { '#used': 'used', '#rev': 'rev', '#pageRevs': 'pageRevs', '#p': String(page), '#claims': 'claims', '#k': claimKey, '#u': 'u' },
              ExpressionAttributeValues: marshall({ ':zero': 0, ':one': 1, ':limit': limit, ':now': now, ':claim': claim }) } },
            { Update: { TableName, Key: key('recs:' + app.id + ':' + page),
              ConditionExpression: 'attribute_exists(id) AND attribute_exists(#records.#rid)',
              UpdateExpression: 'SET #records.#rid.#ai.#step = :running',
              ExpressionAttributeNames: { '#records': 'records', '#rid': recordId, '#ai': 'ai', '#step': stepName },
              ExpressionAttributeValues: marshall({ ':running': { status: 'running', forV } }) } },
          ]);
        } catch (error) {
          if (!cancelled(error)) throw error;
          if (reason(error, 0)) throw live.fail(410, 'This app has closed.');
          if (reason(error, 1)) {
            const fresh = await this.liveHead(app.id) || live.emptyHead();
            if (fresh.used >= limit) throw live.fail(429, 'This app has reached its AI step limit.', 'live_ai_limit');
            throw live.fail(409, 'This step is already running on this record.');
          }
          throw live.fail(409, 'The record changed. Try again.');
        }
        return { ...base, kind: 'record', input: live.stepInput(step, record.fields, record.ai),
          forV, recordId, mark };
      }
      const records = await this.liveRecords(app.id);
      const pairs = records.records.map(r => ({ fields: r.fields, ai: r.ai }));
      const reduced = live.allInput(step, pairs);
      try {
        await transact([
          { ConditionCheck: { TableName, Key: key(app.id),
            ConditionExpression: '#grant = :grant AND #deadline > :now AND attribute_not_exists(#closed)',
            ExpressionAttributeNames: { '#grant': 'grant', '#deadline': 'deadline', '#closed': 'closedAt' },
            ExpressionAttributeValues: marshall({ ':grant': app.grant, ':now': now }) } },
          { Update: { TableName, Key: key('recs:' + app.id),
            ConditionExpression: 'attribute_not_exists(#used) OR #used < :limit',
            UpdateExpression: 'SET #used = if_not_exists(#used, :zero) + :one, #rev = if_not_exists(#rev, :zero) + :one',
            ExpressionAttributeNames: { '#used': 'used', '#rev': 'rev' },
            ExpressionAttributeValues: marshall({ ':zero': 0, ':one': 1, ':limit': limit }) } },
        ]);
      } catch (error) {
        if (!cancelled(error)) throw error;
        if (reason(error, 0)) throw live.fail(410, 'This app has closed.');
        if (reason(error, 1)) throw live.fail(429, 'This app has reached its AI step limit.', 'live_ai_limit');
        throw live.fail(409, 'The app changed. Try again.');
      }
      return { ...base, kind: 'all', input: reduced.input, count: reduced.count, forV: null, recordId: null, mark: null };
    },

    async liveStepEnd(op) {
      const now = op.now;
      const ok = op.ok === true;
      const tokens = Number(op.tokens) || 0;
      const cost = Number(op.cost) || 0;
      const failed = ok ? 0 : 1;
      const usedDelta = ok ? 0 : -1;
      const record = op.kind === 'record';
      const entry = live.stepEntry(op, ok, tokens);
      const names = {
        '#used': 'used', '#tokens': 'tokens', '#calls': 'calls', '#cost': 'cost', '#failed': 'failed',
        '#rev': 'rev',
      };
      const values = { ':zero': 0, ':one': 1, ':usedDelta': usedDelta, ':tokens': tokens, ':cost': cost, ':fail': failed };
      let update = 'SET #used = if_not_exists(#used, :zero) + :usedDelta, #tokens = if_not_exists(#tokens, :zero) + :tokens, #calls = if_not_exists(#calls, :zero) + :one, #cost = if_not_exists(#cost, :zero) + :cost, #failed = if_not_exists(#failed, :zero) + :fail, #rev = if_not_exists(#rev, :zero) + :one';
      let condition = 'attribute_exists(id)';
      const items = [
        { ConditionCheck: { TableName, Key: key(op.appId),
          ConditionExpression: '#deadline > :now AND attribute_not_exists(#closed)',
          ExpressionAttributeNames: { '#deadline': 'deadline', '#closed': 'closedAt' },
          ExpressionAttributeValues: marshall({ ':now': now }) } },
      ];
      if (record) {
        const seq = live.seqOf(op.recordId);
        if (!seq) throw live.fail(400, 'Record not found.');
        const page = live.pageOf(seq);
        const claimKey = op.step + ':' + op.recordId;
        names['#p'] = String(page);
        names['#pageRevs'] = 'pageRevs';
        names['#claims'] = 'claims';
        names['#k'] = claimKey;
        names['#m'] = 'm';
        condition = '#claims.#k.#m = :mark';
        values[':mark'] = op.mark;
        update += ', #pageRevs.#p = if_not_exists(#pageRevs.#p, :zero) + :one REMOVE #claims.#k';
        items.push({ Update: { TableName, Key: key('recs:' + op.appId),
          ConditionExpression: condition, UpdateExpression: update,
          ExpressionAttributeNames: names, ExpressionAttributeValues: marshall(values) } });
        items.push({ Update: { TableName, Key: key('recs:' + op.appId + ':' + page),
          ConditionExpression: 'attribute_exists(id) AND attribute_exists(#records.#rid)',
          UpdateExpression: 'SET #records.#rid.#ai.#step = :entry',
          ExpressionAttributeNames: { '#records': 'records', '#rid': op.recordId, '#ai': 'ai', '#step': op.step },
          ExpressionAttributeValues: marshall({ ':entry': entry }) } });
      } else {
        if (ok && op.report) {
          names['#reports'] = 'reports';
          names['#s'] = op.step;
          values[':report'] = op.report;
          update += ', #reports.#s = :report';
        }
        items.push({ Update: { TableName, Key: key('recs:' + op.appId),
          ConditionExpression: condition, UpdateExpression: update,
          ExpressionAttributeNames: names, ExpressionAttributeValues: marshall(values) } });
      }
      try {
        await transact(items);
      } catch (error) {
        if (!cancelled(error)) throw error;
        if (reason(error, 0)) throw live.fail(410, 'This app has closed.');
        throw live.fail(409, 'This step is no longer running.');
      }
      if (!record) return { at: op.report?.at || now };
      const page = live.pageOf(live.seqOf(op.recordId));
      const data = await this.livePage(op.appId, page);
      return { record: data?.records?.[op.recordId] || null };
    },

    async liveAssistBegin(app, question, turns, now) {
      const assistant = live.validateAssistant(app.assistant);
      if (!assistant) throw live.fail(400, 'This app has no assistant.');
      await this.liveRate('step', app.id, live.LIMITS.stepRate, now,
        'Too many AI step calls. Wait a few seconds and try again.');
      const head = await this.liveHead(app.id) || live.emptyHead();
      const limit = app.aiLimit || live.LIMITS.aiDefault;
      if (head.used >= limit) throw live.fail(429, 'This app has reached its AI step limit.', 'live_ai_limit');
      const steps = live.validateSteps(app.steps || []);
      const all = await this.liveRecords(app.id);
      let state = null;
      try { state = JSON.parse(app.state); } catch { state = null; }
      let snapshot = {};
      try { snapshot = JSON.parse(app.snapshot) || {}; } catch { snapshot = {}; }
      const input = live.assistInput(all.records, steps, state, snapshot.data, snapshot.links);
      try {
        await transact([
          { ConditionCheck: { TableName, Key: key(app.id),
            ConditionExpression: '#grant = :grant AND #deadline > :now AND attribute_not_exists(#closed)',
            ExpressionAttributeNames: { '#grant': 'grant', '#deadline': 'deadline', '#closed': 'closedAt' },
            ExpressionAttributeValues: marshall({ ':grant': app.grant, ':now': now }) } },
          { Update: { TableName, Key: key('recs:' + app.id),
            ConditionExpression: 'attribute_not_exists(#used) OR #used < :limit',
            UpdateExpression: 'SET #used = if_not_exists(#used, :zero) + :one, #rev = if_not_exists(#rev, :zero) + :one',
            ExpressionAttributeNames: { '#used': 'used', '#rev': 'rev' },
            ExpressionAttributeValues: marshall({ ':zero': 0, ':one': 1, ':limit': limit }) } },
        ]);
      } catch (error) {
        if (!cancelled(error)) throw error;
        if (reason(error, 0)) throw live.fail(410, 'This app has closed.');
        if (reason(error, 1)) throw live.fail(429, 'This app has reached its AI step limit.', 'live_ai_limit');
        throw live.fail(409, 'The app changed. Try again.');
      }
      let title = '';
      try { title = JSON.parse(app.snapshot).title || ''; } catch { title = ''; }
      return { appId: app.id, title, assistant, steps, records: input.records, total: input.total,
        truncated: input.truncated, fields: input.fields, answers: input.answers,
        tables: input.tables, links: input.links, question, turns,
        workspace: app.workspace || null, demo: app.demo === true };
    },

    async liveAssistEnd(op) {
      const now = op.now;
      const ok = op.ok === true;
      const tokens = Number(op.tokens) || 0;
      const cost = Number(op.cost) || 0;
      const failed = ok ? 0 : 1;
      const usedDelta = ok ? 0 : -1;
      const values = marshall({ ':zero': 0, ':one': 1, ':tokens': tokens, ':cost': cost, ':fail': failed });
      for (let attempt = 0; attempt < 2; attempt++) {
        const dec = !ok && attempt === 0;
        const usedPart = dec ? '#used = #used - :one' : '#used = if_not_exists(#used, :zero)';
        const condition = dec ? 'attribute_exists(id) AND #used > :zero' : 'attribute_exists(id)';
        try {
          await transact([
            { ConditionCheck: { TableName, Key: key(op.appId),
              ConditionExpression: '#deadline > :now AND attribute_not_exists(#closed)',
              ExpressionAttributeNames: { '#deadline': 'deadline', '#closed': 'closedAt' },
              ExpressionAttributeValues: marshall({ ':now': now }) } },
            { Update: { TableName, Key: key('recs:' + op.appId),
              ConditionExpression: condition,
              UpdateExpression: 'SET ' + usedPart + ', #tokens = if_not_exists(#tokens, :zero) + :tokens, #calls = if_not_exists(#calls, :zero) + :one, #cost = if_not_exists(#cost, :zero) + :cost, #failed = if_not_exists(#failed, :zero) + :fail, #rev = if_not_exists(#rev, :zero) + :one',
              ExpressionAttributeNames: { '#used': 'used', '#tokens': 'tokens', '#calls': 'calls', '#cost': 'cost', '#failed': 'failed', '#rev': 'rev' },
              ExpressionAttributeValues: values } },
          ]);
          return { at: now };
        } catch (error) {
          if (!cancelled(error)) throw error;
          if (reason(error, 0)) throw live.fail(410, 'This app has closed.');
          if (dec && reason(error, 1)) continue;
          throw live.fail(409, 'Could not save this answer. Try again.');
        }
      }
      throw live.fail(409, 'Could not save this answer. Try again.');
    },

    async liveRecords(appId, known) {
      const item = await get(appId);
      if (!item) throw live.fail(404, 'App not found.');
      const app = record(item);
      const head = await this.liveHead(appId) || live.emptyHead();
      const rev = Number(head.rev) || 0;
      if (Number.isInteger(known) && known > 0 && known === rev) return { unchanged: true, rev };
      const records = [], numbers = Object.keys(head.pageRevs || {}).map(Number);
      for (let i = 0; i < numbers.length; i += 16) {
        const group = await Promise.all(numbers.slice(i, i + 16).map(page => this.livePage(appId, page)));
        for (const data of group) if (data) records.push(...Object.values(data.records));
      }
      records.sort((a, b) => live.seqOf(a.id) - live.seqOf(b.id));
      return {
        rev,
        records,
        reports: head.reports || {},
        ai: {
          calls: Number(head.calls) || 0,
          tokens: Number(head.tokens) || 0,
          cost: Number(head.cost) || 0,
          failed: Number(head.failed) || 0,
          used: Number(head.used) || 0,
          limit: app.aiLimit || live.LIMITS.aiDefault,
        },
      };
    },

    // Row scoping: one filter per table for this caller (docs/row-scoping.md).
    // The caller comes from the route, never from the request body.
    async scopeFor(app, schema, viewer) {
      if (viewer === 'owner') return null;
      if (viewer !== 'link' && !(viewer && typeof viewer.email === 'string')) throw live.fail(500, 'Could not complete this request.');
      const rule = tablesLib.parseRule(app.rowRule);
      let companies = [];
      if (rule && rule.by === 'company' && rule.contacts?.store && viewer.email && app.workspace) {
        // Contacts come only from this app's own workspace store.
        const pin = await get(storeOwnerKey(rule.contacts.store));
        if (pin && unmarshall(pin).owner === app.workspace) {
          companies = tablesLib.companiesOf(rule, viewer.email, await this.sharedRows(rule.contacts.store, rule.contacts.object));
        }
      }
      if (rule && rule.by === 'company' && viewer && typeof viewer.company === 'string' &&
          viewer.company.trim() && !companies.some(c => c.toLowerCase() === viewer.company.trim().toLowerCase())) {
        companies = [...companies, viewer.company.trim()];
      }
      return tablesLib.scopeFilters(rule, viewer, schema, companies, tablesLib.parseLocked(app.lockedContacts));
    },
    async setEmbedAuth(app, text, now) {
      const values = { ':now': now };
      if (text) values[':auth'] = text;
      try {
        await client.send(new UpdateItemCommand({
          TableName, Key: key(app.id),
          ConditionExpression: 'attribute_exists(id) AND attribute_not_exists(#closed) AND #deadline > :now',
          UpdateExpression: text ? 'SET embedAuth = :auth' : 'REMOVE embedAuth',
          ExpressionAttributeNames: { '#closed': 'closedAt', '#deadline': 'deadline' },
          ExpressionAttributeValues: marshall(values),
        }));
        return true;
      } catch (error) {
        if (conditional(error)) return false;
        throw error;
      }
    },
    // The owner changed which sites may frame the app (embed.origins).
    async setEmbedOrigins(app, embed, now) {
      const values = { ':now': now };
      if (embed) values[':embed'] = embed;
      try {
        await client.send(new UpdateItemCommand({
          TableName, Key: key(app.id),
          ConditionExpression: 'attribute_exists(id) AND attribute_not_exists(#closed) AND #deadline > :now',
          UpdateExpression: embed ? 'SET embed = :embed' : 'REMOVE embed',
          ExpressionAttributeNames: { '#closed': 'closedAt', '#deadline': 'deadline' },
          ExpressionAttributeValues: marshall(values),
        }));
        return true;
      } catch (error) {
        if (conditional(error)) return false;
        throw error;
      }
    },
    // One jti per app is consumed once; the token expiry bounds the entry.
    async embedReplay(appId, jti, expires, now) {
      const id = 'embr:' + appId + ':' + digest(jti);
      try {
        await client.send(new PutItemCommand({
          TableName,
          Item: marshall({ id, expires, purgeAt: expires + 86400 }),
          ConditionExpression: 'attribute_not_exists(id)',
        }));
        return true;
      } catch (error) {
        if (conditional(error)) return false;
        throw error;
      }
    },
    async embedSessionPut(appId, digestHex, data, expires, now) {
      await client.send(new PutItemCommand({
        TableName,
        Item: marshall({
          id: 'embs:' + digestHex, app: appId, data: JSON.stringify(data), expires,
          purgeAt: Math.ceil(expires / 1000) + 86400,
        }),
      }));
    },
    async embedSessionGet(appId, digestHex, now) {
      const item = await get('embs:' + digestHex);
      if (!item) return null;
      const value = unmarshall(item);
      if (value.app !== appId || Number(value.expires) <= now) return null;
      try { return JSON.parse(value.data); } catch { return null; }
    },
    async setRowRule(app, text, now, locked) {
      // A rule and its contact lock must become visible together.
      const values = { ':now': now };
      const set = [], remove = [];
      for (const [field, value] of [['rowRule', text], ['lockedContacts', locked]]) {
        if (value === undefined) continue;
        if (value) {
          values[':' + field] = value;
          set.push(field + ' = :' + field);
        } else remove.push(field);
      }
      const update = [set.length && 'SET ' + set.join(', '), remove.length && 'REMOVE ' + remove.join(', ')]
        .filter(Boolean).join(' ');
      try {
        await client.send(new UpdateItemCommand({
          TableName, Key: key(app.id),
          ConditionExpression: 'attribute_exists(id) AND attribute_not_exists(#closed) AND #deadline > :now',
          UpdateExpression: update,
          ExpressionAttributeNames: { '#closed': 'closedAt', '#deadline': 'deadline' },
          ExpressionAttributeValues: marshall(values),
        }));
        return true;
      } catch (error) {
        if (error.name === 'ConditionalCheckFailedException') return false;
        throw error;
      }
    },
    // Prospect data (docs/bring-your-data.md). One item per app, person and
    // source holds the sealed credential and the ids of the rows it brought;
    // a string set on the app's index item names them all, so closing the app
    // deletes every one. Each item also expires at the app's deadline.
    async setMadeWith(app, value, now) {
      try {
        await client.send(new UpdateItemCommand({
          TableName, Key: key(app.id),
          ConditionExpression: 'attribute_exists(id) AND attribute_not_exists(#closed) AND #deadline > :now',
          UpdateExpression: 'SET madeWith = :madeWith',
          ExpressionAttributeNames: { '#closed': 'closedAt', '#deadline': 'deadline' },
          ExpressionAttributeValues: marshall({ ':now': now, ':madeWith': value }),
        }));
        return true;
      } catch (error) {
        if (error.name === 'ConditionalCheckFailedException') return false;
        throw error;
      }
    },
    async setGuestData(app, text, now, expected) {
      const values = { ':now': now };
      if (expected) values[':old'] = expected;
      if (text) values[':g'] = text;
      try {
        await client.send(new UpdateItemCommand({
          TableName, Key: key(app.id),
          ConditionExpression: 'attribute_exists(id) AND attribute_not_exists(#closed) AND #deadline > :now' +
            (expected ? ' AND guestData = :old' : ''),
          UpdateExpression: text ? 'SET guestData = :g' : 'REMOVE guestData',
          ExpressionAttributeNames: { '#closed': 'closedAt', '#deadline': 'deadline' },
          ExpressionAttributeValues: marshall(values),
        }));
        return true;
      } catch (error) {
        if (error.name === 'ConditionalCheckFailedException') return false;
        throw error;
      }
    },
    async guestList(appId, email) {
      const prefix = 'gconn:' + appId + ':' + digest(email) + ':';
      const index = await get(guestIndexKey(appId));
      const names = (index?.ks?.SS || []).filter(name => name.startsWith(prefix));
      const found = await batchGet(names);
      return names.map(name => guestConnValue(found.get(name))).filter(Boolean).sort((a, b) => a.created - b.created);
    },
    async guestReplace(app, schema, table, email, source, entry, data, kind, now) {
      const name = guestConnKey(app.id, email, source);
      const purgeAt = app.purgeAt || Math.ceil(app.deadline / 1000) + 30 * 86400;
      for (let attempt = 0; attempt < 3; attempt++) {
        const meta = await tableMeta(app.id);
        const rows = await loadTableRows(app, schema);
        const existing = guestConnOf(await get(name));
        if (kind === 'refreshed' && (!existing || existing.cid !== entry.cid)) throw live.fail(404, 'Record not found.');
        const done = guestdata.replaced(rows[table] || [], existing?.rowIds || [], data, meta.seq);
        rows[table] = done.rows;
        const bytes = guestdata.bytesOf(rows);
        if (bytes > tablesLib.LIMITS.bytes) throw live.fail(429, 'This app has reached its 3 MB row limit.');
        // New rows first: no index names them until the transaction below commits.
        await batchWrite(done.added.map(row => ({ PutRequest: { Item: marshall({
          id: tableRowKey(app.id, table, row.id), tbl: table, rowid: row.id, seq: row.seq,
          data: JSON.stringify(row.data), updated: now, purgeAt }) } })));
        const ids = {};
        for (const row of done.rows) ids[row.id] = row.seq;
        const conn = { cid: existing?.cid || entry.cid, app: app.id, email, source, table, label: entry.label,
          sealed: entry.sealed, rows: data.length, rowIds: done.added.map(row => row.id),
          created: existing?.created || now, updated: now };
        try {
          const guard = appLive(app.id, now);
          guard.ConditionCheck.ConditionExpression += ' AND #deadline = :expected';
          guard.ConditionCheck.ExpressionAttributeValues[':expected'] = { N: String(app.deadline) };
          await transact([
            guard,
            metaWrite(app.id, meta, done.seq, bytes, purgeAt),
            { Put: { TableName, Item: marshall({ id: tableIndexKey(app.id, table), ids: JSON.stringify(ids), purgeAt }) } },
            { Put: { TableName, Item: marshall({ id: name, ...conn, rowIds: JSON.stringify(conn.rowIds),
              purgeAt: Math.ceil(app.deadline / 1000) }) } },
            { Update: { TableName, Key: key(guestIndexKey(app.id)), UpdateExpression: 'ADD ks :k SET purgeAt = :p',
              ExpressionAttributeValues: { ':k': { SS: [name] }, ':p': { N: String(purgeAt) } } } },
          ]);
        } catch (error) {
          await batchWrite(done.added.map(row => ({ DeleteRequest: { Key: key(tableRowKey(app.id, table, row.id)) } })))
            .catch(() => {});
          if (cancelled(error) && reason(error, 0)) throw live.fail(410, 'This app has closed.');
          if (cancelled(error) && (error.CancellationReasons || []).some(r => r?.Code === 'ConditionalCheckFailed')) continue;
          throw error;
        }
        const gone = (existing?.rowIds || []).map(id => ({ DeleteRequest: { Key: key(tableRowKey(app.id, table, id)) } }));
        await batchWrite(gone).catch(() => {});
        return conn;
      }
      throw live.fail(409, 'The app changed. Try again.');
    },
    async guestDrop(app, schema, email, cid, now) {
      const conn = (await this.guestList(app.id, email)).find(c => c.cid === cid);
      if (!conn) return null;
      const name = guestConnKey(app.id, email, conn.source);
      const table = conn.table;
      const purgeAt = app.purgeAt || Math.ceil(app.deadline / 1000) + 30 * 86400;
      const own = table && schema.tables[table] && !schema.tables[table].object;
      for (let attempt = 0; attempt < 3; attempt++) {
        const items = [
          { Delete: { TableName, Key: key(name) } },
          { Update: { TableName, Key: key(guestIndexKey(app.id)), UpdateExpression: 'DELETE ks :k',
            ExpressionAttributeValues: { ':k': { SS: [name] } } } },
        ];
        if (own) {
          const meta = await tableMeta(app.id);
          const rows = await loadTableRows(app, schema);
          const drop = new Set(conn.rowIds);
          rows[table] = (rows[table] || []).filter(row => !drop.has(row.id));
          const ids = {};
          for (const row of rows[table]) ids[row.id] = row.seq;
          items.push(metaWrite(app.id, meta, meta.seq, guestdata.bytesOf(rows), purgeAt),
            { Put: { TableName, Item: marshall({ id: tableIndexKey(app.id, table), ids: JSON.stringify(ids), purgeAt }) } });
        }
        try {
          await transact(items);
        } catch (error) {
          if (cancelled(error) && (error.CancellationReasons || []).some(r => r?.Code === 'ConditionalCheckFailed')) continue;
          throw error;
        }
        if (own) {
          await batchWrite(conn.rowIds.map(id => ({ DeleteRequest: { Key: key(tableRowKey(app.id, table, id)) } })))
            .catch(() => {});
        }
        return conn;
      }
      throw live.fail(409, 'The app changed. Try again.');
    },
    async guestEvent(appId, event) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const item = await get(guestEventsKey(appId));
        const v = item ? Number(item.v?.N) || 0 : 0;
        let list = [];
        try { list = JSON.parse(item?.list?.S || '[]'); } catch { list = []; }
        list = list.concat([event]).slice(-200);
        try {
          await client.send(new PutItemCommand({ TableName,
            Item: marshall({ id: guestEventsKey(appId), list: JSON.stringify(list), v: v + 1,
              purgeAt: Math.ceil(Date.now() / 1000) + 60 * 86400 }),
            ConditionExpression: v ? '#v = :v' : 'attribute_not_exists(id)',
            ...(v ? { ExpressionAttributeNames: { '#v': 'v' }, ExpressionAttributeValues: marshall({ ':v': v }) } : {}) }));
          return;
        } catch (error) {
          if (!conditional(error)) return;
        }
      }
    },
    async guestEvents(appId) {
      const item = await get(guestEventsKey(appId));
      try { return JSON.parse(item?.list?.S || '[]').reverse(); } catch { return []; }
    },
    async guestPurge(appId) {
      const index = await get(guestIndexKey(appId));
      const names = index?.ks?.SS || [];
      await batchWrite(names.concat([guestIndexKey(appId)]).map(name => ({ DeleteRequest: { Key: key(name) } })));
    },
    async tableList(app, schema, table, now, viewer) {
      await this.liveRate('table', app.id, 300, now, 'Too many table reads. Wait a few seconds and try again.');
      const bindings = tablesLib.appBindings(app, schema);
      if (Object.hasOwn(schema.tables, table)) tablesLib.bindingFor(schema, bindings, table, false);
      // Load only the rows of the table asked for: its own rows, or its object's.
      const readable = tablesLib.readableBindings(schema, bindings);
      const scope = await this.scopeFor(app, schema, viewer);
      const rows = await loadTableRows(app, schema, Object.hasOwn(readable, table) ? { [table]: readable[table] } : {},
        table);
      const filter = scope ? scope[table] : null;
      const merged = tablesLib.tableRows(schema, table, rows, bindings.tables[table], filter);
      return tablesLib.presentRows(schema, table, merged);
    },
    async tableFn(app, schema, functions, name, input, owner, now, opts = {}) {
      await this.liveRate('fn', app.id, 120, now, 'Too many function calls. Wait a few seconds and try again.');
      const caller = tablesLib.cleanCaller(opts.caller, owner);
      const fn = Object.hasOwn(functions, name) ? functions[name] : null;
      const why = typeof opts.reason === 'string' ? opts.reason.trim() : null;
      const entry = (changes, error) => tablesLib.auditEntry({ app: app.id, name, fn, caller, reason: why,
        changes, error, at: now });
      let done;
      try {
        done = await this.tableFnRun(app, schema, functions, name, input, owner, now, caller, opts,
          fn ? entry : null);
      } catch (error) {
        if (fn) await this.appendActivity(entry([], error?.message || 'The function failed.'), now);
        throw error;
      }
      // Best effort: the record's own timeline. The app's log already holds the entry.
      for (const ref of done.refs.slice(0, 20)) {
        try {
          await client.send(new UpdateItemCommand({
            TableName, Key: key(recordRefsKey(ref.store, ref.object, ref.id)),
            UpdateExpression: 'SET refs = list_append(if_not_exists(refs, :none), :ref)',
            ExpressionAttributeValues: marshall({ ':none': [], ':ref': [app.id + ':' + done.n] }),
          }));
        } catch { /* the app's log still has it */ }
      }
      return done.value;
    },
    // An entry for a call that changed nothing (refused or failed). Retries a
    // counter race; never hides the call's own error.
    async appendActivity(entry, now, onceForMs) {
      // Commit the rolling window with the entry so concurrent mints cannot
      // both log an open. DynamoDB TTL cleanup may lag, so check the time too.
      const guard = onceForMs && { Put: {
        TableName,
        Item: marshall({ id: 'actonce:' + digest(JSON.stringify([entry.app, entry.action, entry.caller])),
          untilMs: now + onceForMs, purgeAt: Math.ceil((now + onceForMs) / 1000) }),
        ConditionExpression: 'attribute_not_exists(id) OR untilMs <= :now',
        ExpressionAttributeValues: marshall({ ':now': now }),
      } };
      for (let attempt = 0; attempt < 3; attempt++) {
        const n = await actMeta(entry.app) + 1;
        try {
          const items = activityItems(entry, n, now);
          if (guard) items.unshift(guard);
          await transact(items);
          return n;
        } catch (error) {
          if (!cancelled(error) || (guard && reason(error, 0))) return 0;
        }
      }
      return 0;
    },
    async activity(appId, limit = 100) {
      const n = await actMeta(appId);
      const names = [];
      for (let i = n; i > 0 && names.length < Math.min(limit, 200); i--) names.push(actKey(appId, i));
      const found = await batchGet(names);
      return names.map(name => entryOf(found.get(name))).filter(Boolean);
    },
    async recordHistory(storeId, object, id, limit = 100) {
      const item = await get(recordRefsKey(storeId, object, id));
      const refs = item ? (unmarshall(item).refs || []).slice(-Math.min(limit, 200)).reverse() : [];
      const names = refs.map(ref => {
        const at = String(ref).lastIndexOf(':');
        return actKey(String(ref).slice(0, at), String(ref).slice(at + 1));
      });
      const found = await batchGet(names);
      return names.map(name => entryOf(found.get(name))).filter(Boolean);
    },
    async tableFnRun(app, schema, functions, name, input, owner, now, caller, opts, entry) {
      const bindings = tablesLib.appBindings(app, schema);
      const readable = tablesLib.readableBindings(schema, bindings);
      const scope = await this.scopeFor(app, schema, opts.viewer);
      for (let attempt = 0; attempt < 3; attempt++) {
        const meta = await tableMeta(app.id);
        const sharedMetas = {};
        for (const [table, binding] of Object.entries(readable)) {
          sharedMetas[table] = await sharedMeta(binding.store, binding.object);
        }
        const rows = await loadTableRows(app, schema, readable);
        const bound = { on: bindings.on, tables: {} };
        for (const [table, binding] of Object.entries(readable)) {
          bound.tables[table] = { ...binding, seq: sharedMetas[table].seq };
        }
        const result = await tablesLib.callFunction({ schema, functions, name, input, rows, seq: meta.seq, owner, bound,
          caller, app: app.id, reason: opts.reason, confirmed: opts.confirmed, scope });
        const n = entry ? await actMeta(app.id) + 1 : 0;
        const audit = entry ? { entry: entry(result.changes, null), n } : null;
        try {
          await saveTableRows(app, schema, rows, result.rows, result.seq, now, meta, readable, sharedMetas, result.seqs,
            audit);
          const refs = result.changes.filter(change => readable[change.table])
            .map(change => ({ store: readable[change.table].store, object: readable[change.table].object, id: change.id }));
          return { value: result.value, n, refs };
        } catch (error) {
          if (attempt < 2 && Number(error?.status) === 409) continue;
          throw error;
        }
      }
      throw live.fail(409, 'The app changed. Try again.');
    },
    // The operator pushes new bindings when the owner changes access or the switch.
    // A binding never moves an app to another store.
    async setBindings(app, text, owner, now) {
      const values = { ':now': now, ':release': Number(app.release) || 0 };
      if (text) values[':b'] = text;
      const items = [{ Update: {
        TableName, Key: key(app.id),
        ConditionExpression: 'attribute_exists(id) AND attribute_not_exists(#closed) AND #deadline > :now AND ' +
          '(attribute_not_exists(#r) OR #r = :release)',
        UpdateExpression: text ? 'SET bindings = :b' : 'REMOVE bindings',
        ExpressionAttributeNames: { '#closed': 'closedAt', '#deadline': 'deadline', '#r': 'release' },
        ExpressionAttributeValues: marshall(values),
      } }];
      const ownerItem = text ? storeOwnerItem(text, owner) : null;
      if (ownerItem) items.push(ownerItem);
      try {
        await transact(items);
        return true;
      } catch (error) {
        if (cancelled(error) && reason(error, 0)) return false;
        if (ownerItem && cancelled(error) && reason(error, 1)) throw live.fail(403, OTHER_WORKSPACE);
        throw error;
      }
    },
    // Every row of one map object, to check a field before it becomes unique.
    async sharedRows(store, object) {
      const rows = await loadTableRows({ id: '' }, { tables: {} }, { rows: { store, object } });
      return rows.rows || [];
    },
    // Row counts per object, for the Business map. Never a row value.
    async storeCounts(store, objects) {
      const counts = {};
      for (const object of objects) counts[object] = (await sharedMeta(store, object)).rows;
      return counts;
    },
    async release(app, snapshot, steps, aiLimit, assistant, embed, release, now, marks, bindings, madeWith) {
      const sets = ['#r = :release', 'steps = :steps', 'aiLimit = :aiLimit'];
      const removes = ['#snapshot'];
      const names = { '#closed': 'closedAt', '#deadline': 'deadline', '#snapshot': 'snapshot', '#r': 'release' };
      const values = {
        ':now': now, ':old': Number(app.release) || 0,
        ':release': release, ':steps': steps, ':aiLimit': aiLimit,
      };
      if (madeWith !== undefined) { sets.push('madeWith = :madeWith'); values[':madeWith'] = madeWith; }
      if (marks) {
        if (marks.workspace !== undefined) {
          names['#ws'] = 'workspace';
          sets.push('#ws = :workspace');
          values[':workspace'] = marks.workspace;
        }
        names['#demo'] = 'demo';
        sets.push('#demo = :demo');
        values[':demo'] = marks.demo === true;
      }
      if (assistant) { sets.push('assistant = :assistant'); values[':assistant'] = assistant; }
      else removes.push('assistant');
      if (embed) { sets.push('embed = :embed'); values[':embed'] = embed; }
      else removes.push('embed');
      let ownerItem = null;
      if (bindings) {
        if (bindings.text) {
          sets.push('bindings = :bindings');
          values[':bindings'] = bindings.text;
          ownerItem = storeOwnerItem(bindings.text, bindings.owner);
        } else removes.push('bindings');
      }
      const expression = 'SET ' + sets.join(', ') + ' REMOVE ' + removes.join(', ');
      try {
        await transact([{ Update: {
          TableName, Key: key(app.id),
          ConditionExpression: 'attribute_exists(id) AND attribute_not_exists(#closed) AND #deadline > :now AND (attribute_not_exists(#r) OR #r = :old)',
          UpdateExpression: expression,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: marshall(values),
        } }, dropPage(app), { Put: { TableName,
          Item: marshall({ id: pageKey({ id: app.id, release }), code: snapshot,
            purgeAt: app.purgeAt || Math.ceil(app.deadline / 1000) + 30 * 86400 }) } },
          ...(ownerItem ? [ownerItem] : [])]);
        return true;
      } catch (error) {
        if (cancelled(error) && reason(error, 0)) return false;
        if (ownerItem && cancelled(error) && reason(error, 3)) throw live.fail(403, OTHER_WORKSPACE);
        throw error;
      }
    },
    async livePurge(app) {
      const head = await this.liveHead(app.id);
      if (head) {
        for (const page of Object.keys(head.pageRevs || {})) {
          await client.send(new DeleteItemCommand({ TableName, Key: key('recs:' + app.id + ':' + page) }));
        }
      }
      await client.send(new DeleteItemCommand({ TableName, Key: key('recs:' + app.id) }));
    },

    async allowAction(grant, now) {
      const window = Math.floor(now / 10000);
      try {
        await client.send(new UpdateItemCommand({
          TableName, Key: key('rate:' + grant + ':' + window),
          ConditionExpression: 'attribute_not_exists(#n) OR #n < :limit',
          UpdateExpression: 'SET purgeAt = :ttl ADD #n :one',
          ExpressionAttributeNames: { '#n': 'attempts' },
          ExpressionAttributeValues: marshall({
            ':limit': 30, ':one': 1, ':ttl': (window + 2) * 10,
          }),
        }));
        return true;
      } catch (error) {
        if (conditional(error)) return false;
        throw error;
      }
    },

    // --- custom site hosts and their end users (see site.js) ---
    // One item per hostname. Its nonce goes in the TXT proof and in every
    // session, so a removed or reconnected host never honours an old cookie.
    async siteHostGet(host) {
      const item = await get('sitehost:' + host);
      if (!item) return null;
      const value = unmarshall(item);
      return { host: value.host, app: value.app, nonce: value.nonce, conn: value.conn, plan: value.plan,
        active: value.active === true, created: value.created };
    },
    // Write a host entry. `expected` is null for a new host, or the entry read
    // before, so two owners racing for one host cannot both win.
    async siteHostPut(entry, expected, purgeAt) {
      const item = { id: 'sitehost:' + entry.host, ...entry, ...(purgeAt ? { purgeAt } : {}) };
      try {
        await client.send(new PutItemCommand({
          TableName, Item: marshall(item),
          ...(expected
            ? { ConditionExpression: '#app = :app AND #nonce = :nonce AND ' +
                (expected.conn ? '#conn = :conn' : 'attribute_not_exists(#conn)'),
              ExpressionAttributeNames: { '#app': 'app', '#nonce': 'nonce', '#conn': 'conn' },
              ExpressionAttributeValues: marshall({ ':app': expected.app, ':nonce': expected.nonce,
                ...(expected.conn ? { ':conn': expected.conn } : {}) }) }
            : { ConditionExpression: 'attribute_not_exists(id)' }),
        }));
        return true;
      } catch (error) {
        if (conditional(error)) return false;
        throw error;
      }
    },
    async siteHostDrop(host, app) {
      try {
        await client.send(new DeleteItemCommand({
          TableName, Key: key('sitehost:' + host),
          ConditionExpression: '#app = :app',
          ExpressionAttributeNames: { '#app': 'app' },
          ExpressionAttributeValues: marshall({ ':app': app }),
        }));
      } catch (error) {
        if (!conditional(error)) throw error;
      }
    },
    // One code per app and email; a new request replaces the old one.
    async siteCodeSet(app, email, salt, hash, expires) {
      await client.send(new PutItemCommand({ TableName, Item: marshall({
        id: siteCodeKey(app, email), salt, hash, tries: 0, expires,
        purgeAt: Math.ceil(expires / 1000) + 60,
      }) }));
    },
    // Spend one try before the compare, atomically, so parallel guesses
    // cannot share a try. Null when the code is missing, used up or expired.
    async siteCodeTry(app, email, limit, now) {
      try {
        const result = await client.send(new UpdateItemCommand({
          TableName, Key: key(siteCodeKey(app, email)),
          ConditionExpression: 'attribute_exists(id) AND tries < :limit AND expires > :now',
          UpdateExpression: 'ADD tries :one',
          ExpressionAttributeValues: marshall({ ':limit': limit, ':now': now, ':one': 1 }),
          ReturnValues: 'ALL_NEW',
        }));
        const value = unmarshall(result.Attributes);
        return { salt: value.salt, hash: value.hash, tries: Number(value.tries), expires: Number(value.expires) };
      } catch (error) {
        if (conditional(error)) return null;
        throw error;
      }
    },
    // Use a code once: only the caller that deletes this exact hash wins.
    async siteCodeUse(app, email, hash) {
      try {
        await client.send(new DeleteItemCommand({
          TableName, Key: key(siteCodeKey(app, email)),
          ConditionExpression: '#hash = :hash',
          ExpressionAttributeNames: { '#hash': 'hash' },
          ExpressionAttributeValues: marshall({ ':hash': hash }),
        }));
        return true;
      } catch (error) {
        if (conditional(error)) return false;
        throw error;
      }
    },
    // A stable id per app and email, made on the first sign-in.
    async siteUserEnsure(app, email, now) {
      const id = 'siteuser:' + app + ':' + digest(email);
      const user = randomBytes(16).toString('hex');
      const result = await client.send(new UpdateItemCommand({
        TableName, Key: key(id),
        UpdateExpression: 'SET #user = if_not_exists(#user, :user), #first = if_not_exists(#first, :now), #last = :now',
        ExpressionAttributeNames: { '#user': 'user', '#first': 'first', '#last': 'last' },
        ExpressionAttributeValues: marshall({ ':user': user, ':now': now }),
        ReturnValues: 'ALL_NEW',
      }));
      return unmarshall(result.Attributes).user;
    },
    // Sessions are keyed by a hash of the cookie value, never the value.
    async siteSessionSet(hash, session) {
      await client.send(new PutItemCommand({ TableName, Item: marshall({
        id: 'sitesess:' + hash, ...session, purgeAt: Math.ceil(session.expires / 1000),
      }) }));
    },
    async siteSessionGet(hash) {
      const item = await get('sitesess:' + hash);
      if (!item) return null;
      const { app, host, nonce, user, email, expires } = unmarshall(item);
      return { app, host, nonce, user, email, expires };
    },
    async siteSessionDrop(hash) {
      await client.send(new DeleteItemCommand({ TableName, Key: key('sitesess:' + hash) }));
    },
    // Fixed-window counter for the sign-in flow.
    async siteRate(bucket, limit, windowMs, now) {
      const window = Math.floor(now / windowMs);
      try {
        await client.send(new UpdateItemCommand({
          TableName, Key: key('siterate:' + digest(bucket) + ':' + window),
          ConditionExpression: 'attribute_not_exists(#n) OR #n < :limit',
          UpdateExpression: 'SET purgeAt = :ttl ADD #n :one',
          ExpressionAttributeNames: { '#n': 'n' },
          ExpressionAttributeValues: marshall({
            ':limit': limit, ':one': 1, ':ttl': Math.ceil(((window + 2) * windowMs) / 1000),
          }),
        }));
        return true;
      } catch (error) {
        if (conditional(error)) return false;
        throw error;
      }
    },
    // How many uses a window has had, without spending one.
    async siteRateUsed(bucket, windowMs, now) {
      const window = Math.floor(now / windowMs);
      const out = await client.send(new GetItemCommand({
        TableName, Key: key('siterate:' + digest(bucket) + ':' + window), ConsistentRead: true,
      }));
      return Number(out.Item?.n?.N || 0);
    },
  };
}

module.exports = { dynamo };
