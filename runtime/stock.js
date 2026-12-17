'use strict';

// The counter is an assigned-only registry view. Only its pinned reducer may
// trigger automatic closure. No user-supplied script decides who is finished.
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const action = readFileSync(require.resolve('./stock-action.js'), 'utf8').trim();
const prefix = '<!doctype html><html><body><script type="application/json" id="untl-stock-v1">';
const suffix = '</script></body></html>';

function prepare(app, check) {
  if (!app.html.startsWith(prefix)) return false;
  check(app.server === action && app.html.endsWith(suffix) && Array.isArray(app.assignments));
  let map;
  try { map = JSON.parse(app.html.slice(prefix.length, -suffix.length)); }
  catch { check(false); }
  check(map && Object.keys(map).sort().join(',') === 'expected,item,key,site,source');
  const fields = [map.key, map.site, map.item, map.expected];
  check(new Set(fields).size === 4 && [map.source, ...fields].every(f => typeof f === 'string' && f.length && f.length <= 256));
  const ids = new Set();
  for (const slot of app.assignments) {
    const rows = slot?.data?.[map.source];
    check(Array.isArray(rows) && rows.length > 0);
    const Inventory = rows.map(row => {
      check(row && fields.every(f => Object.hasOwn(row, f)));
      const raw = row[map.expected];
      check(typeof raw === 'number' || (typeof raw === 'string' && /^[0-9]{1,8}$/.test(raw)));
      const expected = Number(raw);
      check(Number.isInteger(expected) && expected >= 0 && expected <= 99999999);
      const values = [row[map.key], row[map.site], row[map.item]];
      check(values.every(v => (typeof v === 'string' || Number.isSafeInteger(v)) && String(v).trim()));
      const [id, site, item] = values.map(String);
      check(!ids.has(id) && ids.size < 100);
      ids.add(id);
      return {id, site, item, expected};
    });
    slot.data = {Inventory};
    slot.links = [];
  }
  return true;
}

// Build the organizer's ledger and one bounded child from the latest archive.
// On a concurrent save this runs again against the winner's counts. Existing
// assignment state is isolated, and reassignment starts with an empty count.
function reconcile(id, archive, projections, now) {
  const inventory = [];
  const affected = [];
  let complete = true;
  let firstPass = true;
  for (const slot of archive.assignments) {
    const counts = new Map((slot.state.counts || []).map(r => [r.id, r]));
    for (const row of projections[slot.id].data.Inventory) {
      const entry = counts.get(row.id);
      const count = entry?.count ?? null;
      const recount = entry?.recount ?? null;
      const needsRecount = !!entry?.mismatch && recount === null;
      if (count === null) firstPass = false;
      if (entry?.mismatch) affected.push({id:row.id, assignment:slot.id, done:!needsRecount});
      const final = needsRecount ? null : recount ?? count;
      const variance = final === null ? null : final - row.expected;
      const status = count === null ? 'pending' : needsRecount ? 'recount' : variance ? 'variance' : 'matched';
      inventory.push({...row,count,recount,final,variance,status});
      if (final === null) complete = false;
    }
  }
  archive.inventory = inventory;
  if (affected.length || archive.recount) {
    const previous = archive.recount;
    const finished = firstPass && affected.every(r => r.done);
    archive.recount = {
      id: previous?.id ?? createHash('sha256').update('stock:1:'+id).digest('hex'),
      parentId:id, depth:1, createdAt:previous?.createdAt ?? now,
      closedAt: finished ? previous?.closedAt ?? now : null,
      items:affected,
    };
  }
  if (complete && inventory.length) {
    archive.completedAt = now;
    return true;
  }
  return false;
}

function visible(data) {
  return {Inventory:data.Inventory.map(({id,site,item})=>({id,site,item}))};
}
module.exports = {prefix, prepare, reconcile, visible};
