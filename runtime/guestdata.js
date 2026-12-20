'use strict';
// Prospect data on hosted apps (docs/bring-your-data.md). The owner allows
// one table of the app; a signed-in person on the app's own address connects
// a source; the studio side reads it (operator/guestpull.js) and this runtime
// writes the rows under the row rule with the person's own email in the rule
// field. Only that person and the owner see them. The sealed credential is
// stored for refresh, never returned to a page, and deleted on disconnect and
// when the app ends.
const tablesLib = require('./tables');

const SOURCES = ['csv', 'json', 'sheets', 'postgres', 'mysql', 'hubspot'];
const TITLES = { csv: 'CSV', json: 'JSON', sheets: 'Google Sheets', postgres: 'Postgres', mysql: 'MySQL', hubspot: 'HubSpot' };
const MAX_ROWS = 2000;
const MAX_CONNECTIONS = 8;
const MAX_LABEL = 80;
const MAX_SEALED = 8000;

function fail(status, message) {
  const error = Error(message);
  error.status = status;
  return error;
}

// The owner's setting as the operator pushed it, or null when it is off.
function parseConfig(text) {
  if (!text) return null;
  let value;
  try { value = JSON.parse(text); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const { table, field, sources, host } = value;
  if (!tablesLib.validName(table) || !tablesLib.validName(field) || !Array.isArray(sources)) return null;
  if (host !== undefined && !validHost(host)) return null;
  const list = sources.filter(s => SOURCES.includes(s));
  return list.length ? { table, field, sources: [...new Set(list)], ...(host ? { host } : {}) } : null;
}

// The app's own address, where a person on the plain share link signs in.
function validHost(host) {
  return typeof host === 'string' && host.length <= 253 &&
    /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host);
}

function checkConfig(value) {
  if (value === null) return '';
  const cfg = parseConfig(JSON.stringify(value));
  if (!cfg || Object.keys(value).some(k => !['table', 'field', 'sources', 'host'].includes(k))) {
    throw fail(400, 'Invalid setting.');
  }
  return JSON.stringify(cfg);
}

// The app's live setting and table, or a plain refusal. The row rule must
// still be each person by email on the setting's field, so one person's rows
// can never show to another.
function liveTarget(app, schema) {
  const cfg = parseConfig(app.guestData);
  if (!cfg) return null;
  const rule = tablesLib.parseRule(app.rowRule);
  const spec = schema.tables[cfg.table];
  if (!rule || rule.kind !== 'match' || rule.by !== 'email' || rule.field !== cfg.field || !spec || spec.object ||
      spec.columns[cfg.field]?.type !== 'text') {
    return null;
  }
  return { ...cfg, spec };
}

// The rows the studio side sent, checked again here: only the table's own
// columns, plain values, the rule field always this person's email, and the
// per-row and per-connection limits.
function cleanRows(spec, field, email, rows) {
  if (!Array.isArray(rows) || !rows.length) {
    throw fail(400, 'No rows were found in that source. Check it has data and try again.');
  }
  if (rows.length > MAX_ROWS) throw fail(400, 'A connection can bring at most 2,000 rows. Narrow the data and try again.');
  return rows.map(raw => {
    const data = {};
    for (const [name, col] of Object.entries(spec.columns)) {
      if (name === field) { data[name] = email; continue; }
      const value = raw && typeof raw === 'object' ? raw[name] : undefined;
      if (value === null || value === undefined) continue;
      const kind = typeof value;
      if (col.type === 'number' ? kind === 'number' && Number.isFinite(value)
        : col.type === 'yesno' ? kind === 'boolean'
          : kind === 'string' && value.length <= tablesLib.LIMITS.textChars) {
        data[name] = value;
      }
    }
    if (Buffer.byteLength(JSON.stringify(data)) > tablesLib.LIMITS.rowBytes) {
      throw fail(400, 'A row can hold at most 8 KB. Shorten long text in your data and try again.');
    }
    return data;
  });
}

function cleanLabel(label, source) {
  const text = typeof label === 'string' ? [...label].filter(c => c >= ' ').join('').trim().slice(0, MAX_LABEL) : '';
  return text || TITLES[source];
}

function cleanSealed(sealed) {
  if (sealed === '') return '';
  if (typeof sealed !== 'string' || !/^v1:[0-9a-f]+$/.test(sealed) || sealed.length > MAX_SEALED) {
    throw fail(502, 'The source could not be read. Try again in a moment.');
  }
  return sealed;
}

// The app's rows after one person's rows from one source are replaced: the
// old ones go, the new ones get fresh ids after the app's sequence. Caps the
// whole app at its 2,000 rows and 3 MB.
function replaced(list, oldIds, data, seq) {
  const drop = new Set(oldIds);
  const kept = list.filter(row => !drop.has(row.id));
  let next = seq;
  const added = data.map(d => { next += 1; return { id: 'r' + next, seq: next, data: d }; });
  const all = kept.concat(added);
  if (all.length > tablesLib.LIMITS.rows) {
    throw fail(429, 'This app has reached its 2,000 row limit. Disconnect another source or bring fewer rows.');
  }
  return { rows: all, added, seq: next };
}

function bytesOf(rowsByTable) {
  let bytes = 0;
  for (const list of Object.values(rowsByTable)) for (const row of list) bytes += Buffer.byteLength(JSON.stringify(row.data));
  return bytes;
}

function who(email) {
  const domain = email.split('@')[1] || '';
  const name = domain.split('.')[0] || email;
  return name ? name[0].toUpperCase() + name.slice(1) : email;
}

function eventOf(kind, email, source, rows, at) {
  const title = TITLES[source] || 'a source';
  const count = rows.toLocaleString('en-US') + (rows === 1 ? ' row' : ' rows');
  const text = kind === 'disconnected' ? `${who(email)} disconnected ${title}`
    : kind === 'refreshed' ? `${who(email)} refreshed ${count} from ${title}`
      : `${who(email)} connected ${count} from ${title}`;
  return { at, kind, email, source, rows, text };
}

const view = c => ({ id: c.cid, source: c.source, label: c.label, rows: c.rows, updated: c.updated });

module.exports = {
  SOURCES, TITLES, MAX_CONNECTIONS, parseConfig, checkConfig, liveTarget, cleanRows, cleanLabel, cleanSealed,
  replaced, bytesOf, eventOf, view, fail,
};
