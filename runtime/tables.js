'use strict';

// App tables and server functions: shared schema rules, the in-memory database
// API a function sees, and the worker call that runs the function in QuickJS.
const { Worker } = require('node:worker_threads');

const LIMITS = Object.freeze({
  tables: 8,
  columns: 24,
  indexes: 4,
  functions: 8,
  name: 32,
  codeBytes: 8_000,
  rows: 2_000,
  bytes: 3_000_000,
  rowBytes: 8_192,
  textChars: 2_000,
  inputBytes: 32_000,
  outputBytes: 64_000,
});

function fail(status, message) {
  const error = Error(message);
  error.status = status;
  return error;
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validName = name => typeof name === 'string' && name.length > 0 && name.length <= LIMITS.name &&
  /^[a-z][a-z0-9_]*$/.test(name);
const TYPES = new Set(['text', 'number', 'yesno', 'date', 'ref']);

function parseSchema(value) {
  const schema = { tables: {} };
  if (value === undefined || value === null) return schema;
  if (!isObject(value)) throw fail(400, 'tables must be an object of table names with columns and indexes.');
  const names = Object.keys(value);
  if (!names.length) return schema;
  if (names.length > LIMITS.tables) throw fail(400, `tables allows at most ${LIMITS.tables} tables.`);
  for (const name of names) {
    if (!validName(name)) {
      throw fail(400, `Table name "${name}" must be lowercase letters, digits or _ and at most ${LIMITS.name} characters.`);
    }
    const body = value[name];
    if (!isObject(body)) throw fail(400, `tables.${name} must be an object with these keys: columns, indexes, object, access.`);
    for (const key of Object.keys(body)) {
      if (!['columns', 'indexes', 'object', 'access'].includes(key)) {
        throw fail(400, `Unknown key "tables.${name}.${key}". Allowed keys: columns, indexes, object, access.`);
      }
    }
    let object = null;
    if (body.object !== undefined && body.object !== null) {
      if (!validName(body.object)) {
        throw fail(400, `tables.${name}.object must be a map object name: lowercase letters, digits or _ and at most ${LIMITS.name} characters.`);
      }
      object = body.object;
    }
    let access = null;
    if (body.access !== undefined && body.access !== null) {
      if (!object) throw fail(400, `tables.${name}.access is only allowed with object.`);
      if (body.access !== 'read' && body.access !== 'write') throw fail(400, `tables.${name}.access must be read or write.`);
      access = body.access;
    }
    if (!isObject(body.columns)) throw fail(400, `tables.${name}.columns must be an object of column names.`);
    const columns = {};
    const colNames = Object.keys(body.columns);
    if (!colNames.length || colNames.length > LIMITS.columns) {
      throw fail(400, `Table "${name}" must have 1 to ${LIMITS.columns} columns.`);
    }
    for (const col of colNames) {
      if (col === 'id') throw fail(400, `Column "id" is reserved in table "${name}". Every row has an id.`);
      if (!validName(col)) {
        throw fail(400, `Column name "${col}" in table "${name}" must be lowercase letters, digits or _ and at most ${LIMITS.name} characters.`);
      }
      const spec = body.columns[col];
      if (!isObject(spec)) {
        throw fail(400, `tables.${name}.columns.${col} must be an object with these keys: type, required, unique, table.`);
      }
      for (const key of Object.keys(spec)) {
        if (!['type', 'required', 'unique', 'table'].includes(key)) {
          throw fail(400, `Unknown key "tables.${name}.columns.${col}.${key}". Allowed keys: type, required, unique, table.`);
        }
      }
      if (!TYPES.has(spec.type)) {
        throw fail(400, `tables.${name}.columns.${col}.type must be one of: text, number, yesno, date, ref.`);
      }
      if (spec.type === 'ref') {
        if (typeof spec.table !== 'string' || !spec.table) {
          throw fail(400, `tables.${name}.columns.${col}.table is required for a ref column.`);
        }
      } else if (Object.hasOwn(spec, 'table')) {
        throw fail(400, `tables.${name}.columns.${col}.table is only allowed on a ref column.`);
      }
      for (const flag of ['required', 'unique']) {
        if (spec[flag] !== undefined && typeof spec[flag] !== 'boolean') {
          throw fail(400, `tables.${name}.columns.${col}.${flag} must be true or false.`);
        }
      }
      columns[col] = {
        type: spec.type,
        ...(spec.type === 'ref' ? { table: spec.table } : {}),
        required: spec.required === true,
        unique: spec.unique === true,
      };
    }
    const indexes = [];
    if (body.indexes !== undefined) {
      if (!Array.isArray(body.indexes)) throw fail(400, `tables.${name}.indexes must be a list of column names.`);
      if (body.indexes.length > LIMITS.indexes) {
        throw fail(400, `Table "${name}" allows at most ${LIMITS.indexes} indexes.`);
      }
      for (const col of body.indexes) {
        if (typeof col !== 'string' || !Object.hasOwn(columns, col)) {
          throw fail(400, `tables.${name}.indexes names "${col}", which is not a column of "${name}".`);
        }
        if (!indexes.includes(col)) indexes.push(col);
      }
    }
    if (object && Object.values(columns).some(spec => spec.type === 'ref')) {
      throw fail(400, `Table "${name}" uses a map object, so it cannot have ref columns yet.`);
    }
    schema.tables[name] = object
      ? { columns, indexes, object, access: access || 'write' }
      : { columns, indexes };
  }
  const objects = new Map();
  for (const [name, table] of Object.entries(schema.tables)) {
    if (!table.object) continue;
    if (objects.has(table.object)) {
      throw fail(400, `Tables "${objects.get(table.object)}" and "${name}" both use the map object "${table.object}". Use one table for it.`);
    }
    objects.set(table.object, name);
  }
  for (const [name, table] of Object.entries(schema.tables)) {
    for (const [col, spec] of Object.entries(table.columns)) {
      if (spec.type === 'ref' && !Object.hasOwn(schema.tables, spec.table)) {
        throw fail(400, `A ref column in table "${name}" points to "${spec.table}", which is not a table in this app.`);
      }
    }
  }
  return schema;
}

// Shared map objects. The operator sends each app's bindings: for every table
// that declares `object`, the workspace store id, the object, the mode the owner
// allows (already the lower of the file's access and the owner's cap) and the
// object-wide unique fields. A guest request never carries bindings.
const MODES = ['none', 'read', 'write'];
const storeId = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const NO_BINDINGS = Object.freeze({ on: false, tables: Object.freeze({}) });

function parseBindings(value, schema) {
  if (value === undefined || value === null) return NO_BINDINGS;
  const bad = () => fail(400, 'Invalid bindings.');
  if (!isObject(value) || typeof value.on !== 'boolean' || !isObject(value.tables)) throw bad();
  const tables = {};
  let store = null;
  let matchBytes = 0;
  for (const [name, binding] of Object.entries(value.tables)) {
    const table = schema.tables[name];
    if (!table || !table.object || !isObject(binding)) throw bad();
    if (!storeId(binding.store) || binding.object !== table.object || !MODES.includes(binding.mode)) throw bad();
    if (!Array.isArray(binding.unique) || binding.unique.length > LIMITS.columns ||
        !binding.unique.every(validName)) throw bad();
    if (store !== null && binding.store !== store) throw bad();
    store = binding.store;
    // The file's own access is a ceiling too: a read table never writes.
    const mode = table.access === 'read' && binding.mode === 'write' ? 'read' : binding.mode;
    if (binding.match) {
      matchBytes += Buffer.byteLength(JSON.stringify(binding.match));
      if (matchBytes > 256 * 1024 || binding.match.groups?.length > 5000) {
        throw fail(400, 'Too many match groups for this hosted app. Split groups on the Business map or bind fewer tables (256 KiB total, 5,000 groups per table).');
      }
    }
    const match = parseMatch(binding.match);
    tables[name] = { store: binding.store, object: binding.object, mode, unique: [...new Set(binding.unique)].sort(),
      ...(match ? { match } : {}) };
  }
  return { on: value.on, tables };
}

// Identity matching pushed with the bindings (docs/identity.md). The operator
// sends the accepted groups, the object's fields and the owner's per-field
// source choice; the runtime reads matched records through them. Anything that
// does not fit refuses the bindings (fail closed), never guesses.
const MATCH_SOURCE = /^(?:map:[a-z][a-z0-9_]*|list:[^|]{1,64})$/;
const matchSource = value => typeof value === 'string' && value.length <= 80 && MATCH_SOURCE.test(value);
function parseMatch(value) {
  if (value === undefined || value === null) return null;
  const bad = () => fail(400, 'Invalid bindings.');
  if (!isObject(value)) throw bad();
  if (!Array.isArray(value.fields) || value.fields.length > 64 ||
      !value.fields.every(f => typeof f === 'string' && f.length <= 64 && /^[a-z][a-z0-9_]*$/.test(f))) throw bad();
  const precedence = {};
  if (value.precedence !== undefined && value.precedence !== null) {
    if (!isObject(value.precedence) || Object.keys(value.precedence).length > 100) throw bad();
    for (const [field, source] of Object.entries(value.precedence)) {
      if (!matchSource(source) || !value.fields.includes(field)) throw bad();
      precedence[field] = source;
    }
  }
  if (!Array.isArray(value.groups) || value.groups.length > 5000) throw bad();
  const groups = [];
  for (const group of value.groups) {
    if (!isObject(group) || typeof group.record !== 'string' || typeof group.anchor !== 'string' ||
        group.record.length > 128 || group.anchor.length > 128 || typeof group.made !== 'boolean' ||
        !Array.isArray(group.members) || group.members.length > 200 ||
        !Array.isArray(group.parts) || group.parts.length > 200) throw bad();
    const members = group.members.map(m => {
      if (!isObject(m) || !matchSource(m.source) || typeof m.id !== 'string' || !m.id || m.id.length > 128) throw bad();
      return { source: m.source, id: m.id };
    });
    const parts = group.parts.map(part => {
      if (!isObject(part) || !matchSource(part.source) || !isObject(part.data)) throw bad();
      const data = {};
      for (const [k, v] of Object.entries(part.data)) {
        if (typeof k !== 'string' || k.length > 64) throw bad();
        if (v === null || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 4000) ||
            (typeof v === 'number' && Number.isFinite(v))) data[k] = v;
        else throw bad();
      }
      return { source: part.source, data };
    });
    groups.push({ record: group.record, anchor: group.anchor, made: group.made, members, parts });
  }
  return { fields: [...new Set(value.fields)], precedence, groups };
}

// The store id the bindings name, or null when they name none.
function bindingStore(bindings) {
  const first = Object.values(bindings.tables)[0];
  return first ? first.store : null;
}

// Resolve one table: null for an own table, the binding for a shared one, or a
// refusal with the same words the self-hosted server uses.
function bindingFor(schema, bindings, tableName, write) {
  const table = schema.tables[tableName];
  if (!table || !table.object) return null;
  if (!bindings.on) {
    throw fail(403, 'This app uses a shared map object, but shared objects are off for this workspace.');
  }
  const binding = bindings.tables[tableName];
  const mode = binding && binding.object === table.object ? binding.mode : 'none';
  if (mode === 'none') throw fail(403, 'This app may not use this map object.');
  if (write && mode !== 'write') throw fail(403, 'This app may only read this map object.');
  return binding;
}

// The bindings stored on an app, checked against its current tables. Anything
// that does not fit refuses every bound table: fail closed, never fall back.
function appBindings(app, schema) {
  if (typeof app?.bindings !== 'string' || !app.bindings) return NO_BINDINGS;
  try {
    return parseBindings(JSON.parse(app.bindings), schema);
  } catch {
    return NO_BINDINGS;
  }
}

// The bound tables this call may read, so storage loads only those rows.
function readableBindings(schema, bindings) {
  const out = {};
  if (!bindings.on) return out;
  for (const [name, binding] of Object.entries(bindings.tables)) {
    if (schema.tables[name]?.object === binding.object && binding.mode !== 'none') out[name] = binding;
  }
  return out;
}

// Row scoping (docs/row-scoping.md). The operator pushes one rule per app; the
// runtime turns it, with the caller, into one filter per table. The caller is
// set here only: 'owner' for operator calls, 'link' for a share token, or
// { email } from a verified site session. Never from a request field.
const RULE_BY = ['email', 'domain', 'company', 'list'];
function parseRule(value) {
  if (value === undefined || value === null || value === '') return null;
  let rule = value;
  if (typeof value === 'string') {
    try { rule = JSON.parse(value); } catch { return { kind: 'broken' }; }
  }
  if (!isObject(rule)) return { kind: 'broken' };
  if (rule.kind === 'all') return { kind: 'all' };
  if (rule.kind !== 'match' || !validName(rule.field) || !RULE_BY.includes(rule.by)) return { kind: 'broken' };
  const out = { kind: 'match', field: rule.field, by: rule.by };
  if (rule.by === 'company') {
    const c = isObject(rule.contacts) ? rule.contacts : {};
    out.contacts = {
      store: storeId(c.store) ? c.store : null,
      object: validName(c.object) ? c.object : 'contact',
      email: validName(c.email) ? c.email : 'email',
      company: validName(c.company) ? c.company : 'company',
    };
  }
  if (rule.by === 'list') {
    out.assign = {};
    if (isObject(rule.assign)) {
      for (const [email, values] of Object.entries(rule.assign)) {
        if (Array.isArray(values)) out.assign[email.toLowerCase()] = values.filter(v => typeof v === 'string');
      }
    }
  }
  return out;
}

const ALL = Object.freeze({ kind: 'all' }), NOTHING = Object.freeze({ kind: 'nothing' });
// The same list as FREE_MAIL in src/identity.rs.
const FREE_MAIL = Object.freeze([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'live.com', 'icloud.com',
  'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'yandex.com', 'zoho.com', 'mail.com',
]);
// The one scope check: which rows of `tableName` this caller may touch.
// `companies` is the person's companies from the CRM contact object, if any.
function scopeFilter(rule, viewer, schema, tableName, companies = []) {
  if (viewer === 'owner') return ALL;
  if (rule && rule.kind === 'all') return ALL;
  if (viewer === 'link') return rule ? NOTHING : ALL;
  const email = isObject(viewer) && typeof viewer.email === 'string' ? viewer.email.toLowerCase() : null;
  if (!email || !rule || rule.kind !== 'match') return NOTHING;
  const spec = schema.tables[tableName]?.columns?.[rule.field];
  if (!spec || spec.type !== 'text') return NOTHING;
  let values = [], domain = false;
  if (rule.by === 'email') values = [email];
  else if (rule.by === 'domain') {
    // A personal mail domain is not a company: everyone at gmail.com would see each other's rows.
    const at = email.includes('@') ? email.split('@').pop() : '';
    values = at && !FREE_MAIL.includes(at) ? [at] : [];
    domain = true;
  }
  else if (rule.by === 'company') values = companies;
  else if (rule.by === 'list') values = rule.assign?.[email] || [];
  if (!values.length) return NOTHING;
  return { kind: 'match', column: rule.field, values, domain };
}

// The map objects the workspace's company rules read as contacts, as the
// operator sends them with the deploy and with each rule change.
function parseLocked(value) {
  let list = value;
  if (typeof value === 'string') {
    try { list = JSON.parse(value); } catch { return []; }
  }
  return Array.isArray(list) ? list.filter(validName) : [];
}

// `locked` names the map objects any app of the workspace reads as its
// company-rule contacts. The contact rows live in the shared workspace store,
// so no outside caller of any app may write them, whatever this app's rule is.
function scopeFilters(rule, viewer, schema, companies = [], locked = []) {
  const out = {};
  for (const name of Object.keys(schema.tables)) {
    let filter = scopeFilter(rule, viewer, schema, name, companies);
    if (viewer !== 'owner') {
      const extra = {};
      const object = schema.tables[name]?.object;
      if (rule && rule.kind === 'match') {
        // A caller who sees no rows may still add one, but never with a value in
        // the rule field: it could claim rows for someone else.
        if (filter.kind === 'nothing') extra.stamp = rule.field;
        // Under the company rule the contact object decides who belongs to which
        // company, so only the workspace may change it.
        if (rule.by === 'company' && rule.contacts && object === rule.contacts.object) extra.contacts = true;
      }
      if (object && locked.includes(object)) extra.contacts = true;
      if (Object.keys(extra).length) filter = Object.freeze({ ...filter, ...extra });
    }
    out[name] = filter;
  }
  return out;
}

function scopeAllows(filter, data) {
  if (!filter || filter.kind === 'all') return true;
  if (filter.kind !== 'match') return false;
  const raw = data?.[filter.column];
  if (typeof raw !== 'string') return false;
  const value = raw.trim().toLowerCase();
  if (!value) return false;
  return filter.values.some(v => {
    const want = String(v).toLowerCase();
    return value === want || (filter.domain && value.includes('@') && value.split('@').pop() === want);
  });
}

const NOT_YOURS_ADD = 'You can only add rows that belong to you.';
const NOT_YOURS_CHANGE = 'You can only change rows so they stay yours.';
const CONTACTS_LOCKED = "Only a workspace owner can change the contacts this app's rule reads.";
const MATCHED_DELETE = 'This record is matched with records in other sources. Split it on the Business map before deleting it.';
// A new row of a scoped person takes their one value when the field is empty,
// then must be a row they may see.
// A new row. NOTHING sees no rows but may still add one, like a form; who may
// call the action at all is the action's own check.
function scopeFill(filter, data) {
  if (filter && filter.contacts) throw fail(403, CONTACTS_LOCKED);
  if (filter && filter.kind === 'nothing') {
    const stamped = filter.stamp ? data[filter.stamp] : null;
    if (typeof stamped === 'string' && stamped.trim()) throw fail(403, NOT_YOURS_ADD);
    return;
  }
  if (filter && filter.kind === 'match') {
    const value = data[filter.column];
    if ((value === null || value === undefined || (typeof value === 'string' && !value.trim())) &&
        filter.values.length === 1) data[filter.column] = filter.values[0];
  }
  if (!scopeAllows(filter, data)) throw fail(403, NOT_YOURS_ADD);
}

// The companies of one person in the CRM contact rows.
function companiesOf(rule, email, contactRows) {
  if (!rule || rule.by !== 'company' || !rule.contacts || typeof email !== 'string') return [];
  const out = [];
  for (const row of contactRows || []) {
    const data = row?.data || {};
    const company = typeof data[rule.contacts.company] === 'string' ? data[rule.contacts.company].trim() : '';
    if (typeof data[rule.contacts.email] === 'string' &&
        data[rule.contacts.email].trim().toLowerCase() === email.toLowerCase() &&
        company && !out.some(c => c.toLowerCase() === company.toLowerCase())) out.push(company);
  }
  return out;
}

// Rows of one table a caller may see, for table reads and view-as.
function scopedRows(schema, tableName, rows, filter) {
  if (!filter || filter.kind === 'all') return rows;
  const list = Array.isArray(rows?.[tableName]) ? rows[tableName] : [];
  return { ...rows, [tableName]: list.filter(row => scopeAllows(filter, row.data)) };
}

// Named actions. A function is an action: it may carry a plain label, the
// tables it may change, who may call it, a confirm prompt and a required
// reason. A function with none of these keeps today's rule (ownerOnly means
// Studio callers; otherwise anyone who can open the app) and may change any table.
const ROLES = ['owner', 'builder', 'viewer', 'user', 'guest'];
const ACTION_KEYS = ['code', 'http', 'ownerOnly', 'label', 'writes', 'who', 'confirm', 'reason'];

function parseActionKeys(name, spec, out) {
  if (spec.label !== undefined) {
    if (typeof spec.label !== 'string' || !spec.label.trim() || spec.label.length > 80) {
      throw fail(400, `functions.${name}.label must be text up to 80 characters.`);
    }
    out.label = spec.label.trim();
  }
  if (spec.writes !== undefined) {
    if (!Array.isArray(spec.writes) || spec.writes.length > LIMITS.tables || !spec.writes.every(validName)) {
      throw fail(400, `functions.${name}.writes must be a list of table names.`);
    }
    out.writes = [...new Set(spec.writes)].sort();
  }
  if (spec.who !== undefined) {
    const list = typeof spec.who === 'string' ? [spec.who] : spec.who;
    if (!Array.isArray(list) || !list.length || !list.every(role => role === 'anyone' || ROLES.includes(role))) {
      throw fail(400, `functions.${name}.who must be anyone, or a list of: ${ROLES.join(', ')}.`);
    }
    if (spec.ownerOnly !== undefined) throw fail(400, `functions.${name} uses who, so leave out ownerOnly.`);
    out.who = list.includes('anyone') ? ['anyone'] : [...new Set(list)].sort();
  }
  if (spec.confirm !== undefined) {
    if (typeof spec.confirm !== 'string' || !spec.confirm.trim() || spec.confirm.length > 200) {
      throw fail(400, `functions.${name}.confirm must be text up to 200 characters.`);
    }
    out.confirm = spec.confirm.trim();
  }
  if (spec.reason !== undefined) {
    if (typeof spec.reason !== 'boolean') throw fail(400, `functions.${name}.reason must be true or false.`);
    if (spec.reason) out.reason = true;
  }
}

function parseFunctions(value) {
  const functions = {};
  if (value === undefined || value === null) return functions;
  if (!isObject(value)) throw fail(400, 'functions must be an object of function names.');
  const names = Object.keys(value);
  if (!names.length) return functions;
  if (names.length > LIMITS.functions) throw fail(400, `functions allows at most ${LIMITS.functions} functions.`);
  for (const name of names) {
    if (!validName(name)) {
      throw fail(400, `Function name "${name}" must be lowercase letters, digits or _ and at most ${LIMITS.name} characters.`);
    }
    const spec = value[name];
    if (!isObject(spec)) throw fail(400, `functions.${name} must be an object with these keys: ${ACTION_KEYS.join(', ')}.`);
    for (const key of Object.keys(spec)) {
      if (!ACTION_KEYS.includes(key)) {
        throw fail(400, `Unknown key "functions.${name}.${key}". Allowed keys: ${ACTION_KEYS.join(', ')}.`);
      }
    }
    const hasHttp = spec.http !== undefined;
    if (hasHttp && spec.code !== undefined) throw fail(400, `functions.${name} has both code and http; use one.`);
    if (hasHttp) {
      if (!isObject(spec.http) || Object.keys(spec.http).some(k => k !== 'endpoint') ||
          typeof spec.http.endpoint !== 'string' || !/^[a-z][a-z0-9_]{0,23}$/.test(spec.http.endpoint)) {
        throw fail(400, `functions.${name}.http must be an object with endpoint (lowercase letters, digits or _).`);
      }
      if (typeof spec.label !== 'string' || !spec.label.trim()) {
        throw fail(400, `functions.${name}.label is required for an HTTP action.`);
      }
      functions[name] = { http: { endpoint: spec.http.endpoint }, ownerOnly: spec.ownerOnly === true };
    } else {
      if (typeof spec.code !== 'string' || !spec.code.trim()) {
        throw fail(400, `functions.${name}.code is required.`);
      }
      if (Buffer.byteLength(spec.code) > LIMITS.codeBytes) {
        throw fail(400, `functions.${name}.code is over ${LIMITS.codeBytes / 1000} KB.`);
      }
      if (spec.ownerOnly !== undefined && typeof spec.ownerOnly !== 'boolean') {
        throw fail(400, `functions.${name}.ownerOnly must be true or false.`);
      }
      functions[name] = { code: spec.code, ownerOnly: spec.ownerOnly === true };
    }
    parseActionKeys(name, spec, functions[name]);
  }
  return functions;
}

// Who may call an action. The owner always may. ownerOnly is today's rule:
// a Studio session (owner or builder) and never a link guest or end user.
function actionWho(fn) {
  if (Array.isArray(fn.who)) return fn.who;
  return fn.ownerOnly ? ['builder', 'owner'] : ['anyone'];
}

function callerAllowed(fn, caller) {
  const who = actionWho(fn);
  return caller.role === 'owner' || who.includes('anyone') || who.includes(caller.role);
}

// The caller from the server's own checks. Anything else is a link guest.
function cleanCaller(caller, owner) {
  if (!isObject(caller)) return { role: owner ? 'owner' : 'guest', email: null };
  const role = ROLES.includes(caller.role) ? caller.role : 'guest';
  const email = typeof caller.email === 'string' && caller.email.length <= 254 ? caller.email.toLowerCase() : null;
  return { role, email };
}

// One audit row: who called which action, what it touched, and how it ended.
// Values are capped so a large row never makes a large log.
const AUDIT = Object.freeze({ changes: 20, text: 200, error: 300 });
function capValue(value) {
  if (typeof value === 'string' && value.length > AUDIT.text) return value.slice(0, AUDIT.text) + '...';
  return value;
}
function capFields(fields) {
  if (!isObject(fields)) return null;
  const out = {};
  for (const [key, value] of Object.entries(fields)) out[key] = capValue(value);
  return out;
}
function auditEntry({ app, name, fn, caller, reason, changes, error, at }) {
  const list = Array.isArray(changes) ? changes : [];
  return {
    at, app, action: name, label: fn?.label || null,
    caller: caller.email || (caller.role === 'guest' ? 'link guest' : caller.role),
    role: caller.role,
    reason: typeof reason === 'string' && reason ? reason.slice(0, 500) : null,
    changes: list.slice(0, AUDIT.changes).map(change => ({
      op: change.op, table: change.table, object: change.object || null, id: change.id,
      ...(change.before ? { before: capFields(change.before) } : {}),
      ...(change.after ? { after: capFields(change.after) } : {}),
    })),
    ...(list.length > AUDIT.changes ? { more: list.length - AUDIT.changes } : {}),
    ok: !error,
    ...(error ? { error: String(error).slice(0, AUDIT.error) } : {}),
  };
}

// What one body may carry with the input: a reason and a confirm mark.
function actionExtras(fn, body) {
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  if (fn?.reason && !reason) throw fail(400, 'This action needs a reason. Add one and try again.');
  if (reason.length > 500) throw fail(400, 'Keep the reason under 500 characters.');
  if (fn?.confirm && body?.confirmed !== true) throw fail(400, 'Confirm this action, then try again.');
  return { reason: reason || null };
}

function dateOk(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= days;
}

function validateValue(table, col, spec, value) {
  if (value === null || value === undefined) {
    if (spec.required) throw fail(400, `${table}.${col} is required.`);
    return null;
  }
  if (spec.type === 'text') {
    if (typeof value !== 'string' || Array.from(value).length > LIMITS.textChars || value.includes('\0')) {
      throw fail(400, `${table}.${col} must be text up to ${LIMITS.textChars} characters.`);
    }
    return value;
  }
  if (spec.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw fail(400, `${table}.${col} must be a number.`);
    return value;
  }
  if (spec.type === 'yesno') {
    if (typeof value !== 'boolean') throw fail(400, `${table}.${col} must be true or false.`);
    return value;
  }
  if (spec.type === 'date') {
    if (typeof value !== 'string' || !dateOk(value)) throw fail(400, `${table}.${col} must be a date like 2026-12-18.`);
    return value;
  }
  if (typeof value !== 'string' || !value || value.length > 64) throw fail(400, `${table}.${col} must be a row id.`);
  return value;
}

function compare(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : -1;
  if (b === null || b === undefined) return 1;
  return 0;
}

function matches(value, filter) {
  if (isObject(filter) && Object.keys(filter).length === 1) {
    const op = Object.keys(filter)[0];
    const expected = filter[op];
    if (['eq', 'ne', 'lt', 'lte', 'gt', 'gte'].includes(op)) {
      if (op === 'eq') return value === expected;
      if (op === 'ne') return value !== expected;
      if (op === 'lt') return compare(value, expected) < 0;
      if (op === 'lte') return compare(value, expected) <= 0;
      if (op === 'gt') return compare(value, expected) > 0;
      return compare(value, expected) >= 0;
    }
  }
  return value === filter;
}

class Engine {
  // `shared` maps each readable bound table to { mode, unique, seq }; `on` is the
  // workspace switch. Without them every bound table is refused.
  constructor(schema, rows, seq, bound, writes, scope) {
    this.schema = schema;
    // The tables this action declared it may change; null keeps today's rule.
    this.writes = Array.isArray(writes) ? new Set(writes) : null;
    this.changes = [];
    // One row filter per table for this caller; none means the owner.
    this.scope = isObject(scope) ? scope : null;
    this.bound = { on: bound?.on === true, tables: { ...(bound?.tables || {}) } };
    this.seqs = {};
    for (const [name, b] of Object.entries(this.bound.tables)) {
      this.seqs[name] = Number.isInteger(b.seq) && b.seq >= 0 ? b.seq : 0;
    }
    this.rows = {};
    for (const [table, list] of Object.entries(rows || {})) {
      this.rows[table] = Array.isArray(list)
        ? list.map(row => ({ id: row.id, seq: row.seq, data: { ...(row.data || {}) } }))
        : [];
    }
    this.seq = Number.isInteger(seq) && seq >= 0 ? seq : 0;
  }

  table(name) {
    if (typeof name !== 'string' || !Object.hasOwn(this.schema.tables, name)) {
      throw fail(400, `Unknown table "${name}".`);
    }
    return this.schema.tables[name];
  }

  // Refuse a bound table this call may not read or write.
  guard(name, write) {
    const table = this.table(name);
    if (write && this.writes && !this.writes.has(name)) {
      throw fail(403, `This action may not change "${name}". Add it to the action's writes.`);
    }
    if (table.object) bindingFor(this.schema, this.bound, name, write);
    return table;
  }

  // What one write changed, for the audit log: only the fields that differ.
  record(op, tableName, id, before, after) {
    const table = this.schema.tables[tableName];
    const change = { op, table: tableName, object: table?.object || null, id };
    if (op === 'update') {
      const b = {}, a = {};
      for (const col of Object.keys(table.columns)) {
        const was = before?.[col] === undefined ? null : before[col];
        const now = after?.[col] === undefined ? null : after[col];
        if (JSON.stringify(was) !== JSON.stringify(now)) { b[col] = was; a[col] = now; }
      }
      change.before = b; change.after = a;
    } else if (op === 'insert') change.after = { ...after };
    else change.before = { ...before };
    this.changes.push(change);
  }

  shared(name) {
    return !!this.schema.tables[name]?.object;
  }

  filter(name) {
    return this.scope ? (this.scope[name] || NOTHING) : ALL;
  }

  // The match groups pushed for this bound table, or null when none.
  matchOf(name) {
    if (!this.shared(name)) return null;
    const match = this.bound.tables[name]?.match;
    return match && Array.isArray(match.groups) && match.groups.length ? match : null;
  }

  // Rows of a table this caller may see, matched records folded into one.
  visibleList(name) {
    const filter = this.filter(name);
    const rows = this.list(name);
    const match = this.matchOf(name);
    if (!match) return rows.filter(row => scopeAllows(filter, row.data));
    return applyMatchRows(rows, match, filter, 'map:' + this.schema.tables[name].object);
  }

  // A row the caller may see, or null: someone else's row reads as missing.
  // A matched id reads as its merged record under the requested id.
  visible(name, id) {
    const filter = this.filter(name);
    const rows = this.list(name);
    const match = this.matchOf(name);
    if (match) {
      const merged = matchedGroup(rows, match, id, filter, 'map:' + this.schema.tables[name].object);
      if (merged !== undefined) return merged ? { id, seq: merged.seq, data: merged.data } : null;
    }
    const row = rows.find(item => item.id === id);
    return row && scopeAllows(filter, row.data) ? row : null;
  }

  noRow(name, id) {
    return fail(this.filter(name).kind === 'all' ? 400 : 404, `No row with id "${id}" in "${name}".`);
  }

  list(tableName) {
    if (!Object.hasOwn(this.rows, tableName)) this.rows[tableName] = [];
    return this.rows[tableName];
  }

  present(tableName, row) {
    const table = this.schema.tables[tableName];
    const out = { id: row.id };
    for (const col of Object.keys(table.columns).sort()) {
      out[col] = row.data[col] === undefined ? null : row.data[col];
    }
    return out;
  }

  // Limits count one place: the app's own tables together, or one shared object.
  placeLists(tableName) {
    if (this.shared(tableName)) return [this.list(tableName)];
    return Object.entries(this.rows).filter(([name]) => !this.shared(name)).map(([, list]) => list);
  }

  totalRows(tableName) {
    let total = 0;
    for (const list of this.placeLists(tableName)) total += list.length;
    return total;
  }

  totalBytes(tableName) {
    let total = 0;
    for (const list of this.placeLists(tableName)) {
      for (const row of list) total += Buffer.byteLength(JSON.stringify(row.data));
    }
    return total;
  }

  cleanInsert(tableName, values) {
    if (!isObject(values)) throw fail(400, `Insert into "${tableName}" needs an object of column values.`);
    const table = this.schema.tables[tableName];
    for (const key of Object.keys(values)) {
      if (!Object.hasOwn(table.columns, key)) throw fail(400, `Unknown column "${key}" in table "${tableName}".`);
    }
    const data = {};
    for (const col of Object.keys(table.columns).sort()) {
      const spec = table.columns[col];
      const value = Object.hasOwn(values, col) ? values[col] : null;
      data[col] = validateValue(tableName, col, spec, value);
    }
    return data;
  }

  cleanUpdate(tableName, stored, patch) {
    if (!isObject(patch)) throw fail(400, `Update on "${tableName}" needs an object of changed columns.`);
    const table = this.schema.tables[tableName];
    for (const key of Object.keys(patch)) {
      if (!Object.hasOwn(table.columns, key)) throw fail(400, `Unknown column "${key}" in table "${tableName}".`);
    }
    const data = { ...stored };
    for (const col of Object.keys(table.columns)) {
      if (!Object.hasOwn(patch, col)) continue;
      data[col] = validateValue(tableName, col, table.columns[col], patch[col]);
    }
    return data;
  }

  // On a shared object an update checks only the fields it changes: rows that
  // shared a value before a field became unique can still be edited elsewhere.
  checkUnique(tableName, rowId, data, before = null) {
    const table = this.schema.tables[tableName];
    // A shared object keeps one unique rule for every app that writes it.
    const unique = new Set(Object.entries(table.columns).filter(([, spec]) => spec.unique).map(([col]) => col));
    if (table.object) for (const col of this.bound.tables[tableName]?.unique || []) unique.add(col);
    for (const col of unique) {
      const value = data[col];
      if (value === null || value === undefined) continue;
      if (before && table.object && before[col] === value) continue;
      for (const row of this.list(tableName)) {
        if (row.id === rowId) continue;
        if (row.data[col] === value) {
          throw fail(400, `${tableName}.${col} is already used. Choose another value.`);
        }
      }
    }
  }

  checkRefs(tableName, data) {
    const table = this.schema.tables[tableName];
    for (const [col, spec] of Object.entries(table.columns)) {
      if (spec.type !== 'ref') continue;
      const value = data[col];
      if (value === null || value === undefined) continue;
      if (!this.visible(spec.table, value)) {
        throw fail(400, `${tableName}.${col} points to a row that is not in "${spec.table}".`);
      }
    }
  }

  get(tableName, id) {
    this.guard(tableName, false);
    if (typeof id !== 'string') return null;
    const row = this.visible(tableName, id);
    return row ? this.present(tableName, row) : null;
  }

  listRows(tableName, options) {
    const table = this.guard(tableName, false);
    const opts = options === undefined || options === null ? {} : options;
    if (!isObject(opts)) throw fail(400, 'list options must be an object.');
    for (const key of Object.keys(opts)) {
      if (!['where', 'sort', 'limit', 'offset'].includes(key)) {
        throw fail(400, `Unknown list option "${key}". Use where, sort, limit or offset.`);
      }
    }
    let rows = this.visibleList(tableName);
    if (opts.where !== undefined && opts.where !== null) {
      if (!isObject(opts.where)) throw fail(400, 'list where must be an object of column values.');
      for (const col of Object.keys(opts.where)) {
        if (!Object.hasOwn(table.columns, col)) throw fail(400, `Unknown column "${col}" in table "${tableName}".`);
      }
      rows = rows.filter(row => Object.entries(opts.where).every(([col, filter]) => {
        const value = row.data[col] === undefined ? null : row.data[col];
        return matches(value, filter);
      }));
    }
    if (opts.sort !== undefined && opts.sort !== null) {
      if (typeof opts.sort !== 'string' || !opts.sort) {
        throw fail(400, 'list sort must be a column name, with - in front for descending.');
      }
      const desc = opts.sort.startsWith('-');
      const col = desc ? opts.sort.slice(1) : opts.sort;
      if (!Object.hasOwn(table.columns, col)) throw fail(400, `Unknown column "${col}" in table "${tableName}".`);
      rows.sort((a, b) => {
        const ord = compare(a.data[col] === undefined ? null : a.data[col], b.data[col] === undefined ? null : b.data[col]);
        return desc ? -ord : ord;
      });
    }
    let limit = 100;
    if (opts.limit !== undefined && opts.limit !== null) {
      if (!Number.isInteger(opts.limit) || opts.limit < 0 || opts.limit > 500) {
        throw fail(400, 'list limit must be a whole number from 0 to 500.');
      }
      limit = opts.limit;
    }
    let offset = 0;
    if (opts.offset !== undefined && opts.offset !== null) {
      if (!Number.isInteger(opts.offset) || opts.offset < 0 || opts.offset > LIMITS.rows) {
        throw fail(400, 'list offset must be a whole number from 0 to 2000.');
      }
      offset = opts.offset;
    }
    return rows.slice(offset, offset + limit).map(row => this.present(tableName, row));
  }

  insert(tableName, values) {
    this.guard(tableName, true);
    const shared = this.shared(tableName);
    const data = this.cleanInsert(tableName, values);
    scopeFill(this.filter(tableName), data);
    if (this.totalRows(tableName) >= LIMITS.rows) {
      throw fail(429, shared ? 'Shared objects have reached their 2,000 row limit.' : 'This app has reached its 2,000 row limit.');
    }
    const size = Buffer.byteLength(JSON.stringify(data));
    if (size > LIMITS.rowBytes) throw fail(429, 'A row can hold at most 8 KB. Split long text across rows or shorten it.');
    if (this.totalBytes(tableName) + size > LIMITS.bytes) {
      throw fail(429, shared ? 'Shared objects have reached their 3 MB row limit.' : 'This app has reached its 3 MB row limit.');
    }
    this.checkUnique(tableName, null, data);
    this.checkRefs(tableName, data);
    // A shared object numbers its own rows, so ids never depend on which app wrote them.
    const next = (shared ? this.seqs[tableName] || 0 : this.seq) + 1;
    const id = 'r' + next;
    if (shared) this.seqs[tableName] = next; else this.seq = next;
    const row = { id, seq: next, data };
    this.list(tableName).push(row);
    this.record('insert', tableName, id, null, data);
    return this.present(tableName, row);
  }

  update(tableName, id, patch) {
    this.guard(tableName, true);
    const row = this.visible(tableName, id);
    if (!row) throw this.noRow(tableName, id);
    const filter = this.filter(tableName);
    if (filter.contacts) throw fail(403, CONTACTS_LOCKED);
    const data = this.cleanUpdate(tableName, row.data, patch);
    if (!scopeAllows(filter, data)) throw fail(403, NOT_YOURS_CHANGE);
    // A matched record: the check above ran on the merged row; the write goes
    // to the store row it named, so a split gives each source back unchanged.
    const match = this.matchOf(tableName);
    const here = match ? 'map:' + this.schema.tables[tableName].object : null;
    if (match && matchedGroup(this.list(tableName), match, id, filter, here) !== undefined) {
      const own = this.list(tableName).find(item => item.id === id);
      if (!own) throw this.noRow(tableName, id);
      const ownData = this.cleanUpdate(tableName, own.data, patch);
      const ownSize = Buffer.byteLength(JSON.stringify(ownData));
      if (ownSize > LIMITS.rowBytes) throw fail(429, 'A row can hold at most 8 KB. Split long text across rows or shorten it.');
      const ownDelta = ownSize - Buffer.byteLength(JSON.stringify(own.data));
      if (this.totalBytes(tableName) + ownDelta > LIMITS.bytes) {
        throw fail(429, this.shared(tableName) ? 'Shared objects have reached their 3 MB row limit.' : 'This app has reached its 3 MB row limit.');
      }
      this.checkUnique(tableName, id, ownData, own.data);
      this.checkRefs(tableName, ownData);
      this.record('update', tableName, id, own.data, ownData);
      own.data = ownData;
      const after = matchedGroup(this.list(tableName), match, id, filter, here);
      return this.present(tableName, { id, data: after && after.visible ? after.data : {} });
    }
    const size = Buffer.byteLength(JSON.stringify(data));
    if (size > LIMITS.rowBytes) throw fail(429, 'A row can hold at most 8 KB. Split long text across rows or shorten it.');
    const delta = size - Buffer.byteLength(JSON.stringify(row.data));
    if (this.totalBytes(tableName) + delta > LIMITS.bytes) {
      throw fail(429, this.shared(tableName) ? 'Shared objects have reached their 3 MB row limit.' : 'This app has reached its 3 MB row limit.');
    }
    this.checkUnique(tableName, id, data, row.data);
    this.checkRefs(tableName, data);
    this.record('update', tableName, id, row.data, data);
    row.data = data;
    return this.present(tableName, row);
  }

  delete(tableName, id) {
    this.guard(tableName, true);
    if (this.filter(tableName).contacts) throw fail(403, CONTACTS_LOCKED);
    const rows = this.list(tableName);
    const index = this.visible(tableName, id) ? rows.findIndex(item => item.id === id) : -1;
    if (index < 0) throw this.noRow(tableName, id);
    const match = this.matchOf(tableName);
    if (match && matchedGroup(rows, match, id, this.filter(tableName), 'map:' + this.schema.tables[tableName].object) !== undefined) {
      throw fail(400, MATCHED_DELETE);
    }
    for (const [otherName, other] of Object.entries(this.schema.tables)) {
      for (const [col, spec] of Object.entries(other.columns)) {
        if (spec.type !== 'ref' || spec.table !== tableName) continue;
        if (this.list(otherName).some(row => row.data[col] === id)) {
          throw fail(400, `This row is still used by ${otherName}.${col}.`);
        }
      }
    }
    this.record('delete', tableName, id, rows[index].data, null);
    rows.splice(index, 1);
    return true;
  }

  apply(op, args) {
    const list = Array.isArray(args) ? args : [];
    const text = index => {
      if (typeof list[index] !== 'string') throw fail(400, 'Invalid database request.');
      return list[index];
    };
    if (op === 'get') return this.get(text(0), text(1));
    if (op === 'list') return this.listRows(text(0), list[1] === undefined ? {} : list[1]);
    if (op === 'insert') return this.insert(text(0), list[1]);
    if (op === 'update') return this.update(text(0), text(1), list[2]);
    if (op === 'delete') return this.delete(text(0), text(1));
    throw fail(400, 'Invalid database request.');
  }
}

// --- Reading through the canonical record on the hosted runtime (docs/identity.md). ---
const hasField = value => (typeof value === 'string' && value.trim() !== '') ||
  typeof value === 'number' || typeof value === 'boolean';
const carriesText = value => (typeof value === 'string' && value.trim() !== '') ||
  typeof value === 'number';

// One accepted group as one merged row, with the same rules as identity.rs:
// the merged row passes the caller's row rule, every own store row passes on
// its own, and every other part that carries the rule field passes too. A part
// that fails the rule never fills a field for a restricted caller.
function mergeGroup(match, rowsById, group, filter, here) {
  const own = [];
  for (const m of group.members) {
    if (m.source !== here) continue;
    const row = rowsById.get(m.id);
    if (row) own.push(row);
  }
  own.sort((a, b) => a.seq - b.seq);
  const present = rowsById.get(group.anchor) || own[0];
  if (!present) return null;
  const parts = [];
  if (group.made && present.id === group.anchor) parts.push({ source: here, data: present.data, strict: false });
  for (const row of own) parts.push({ source: here, data: row.data, strict: true });
  for (const part of group.parts) parts.push({ source: part.source, data: part.data, strict: false });
  const merged = { ...present.data };
  const restricted = !!filter && filter.kind !== 'all';
  const fill = restricted ? parts.filter(part => scopeAllows(filter, part.data)) : parts;
  const precedence = match.precedence || {};
  for (const field of match.fields) {
    const winner = precedence[field] !== undefined
      ? fill.find(part => part.source === precedence[field] && hasField(part.data[field]))
      : undefined;
    const first = fill.find(part => hasField(part.data[field]));
    if (winner) merged[field] = winner.data[field];
    else if (first) merged[field] = first.data[field];
  }
  let visible = true;
  if (restricted) {
    visible = scopeAllows(filter, merged) && parts.every(part => {
      const carries = filter.kind === 'match' ? carriesText(part.data[filter.column]) : true;
      if (part.strict || carries) return scopeAllows(filter, part.data);
      return true;
    });
  }
  return { id: present.id, seq: present.seq, data: merged, visible };
}

// Every group of one match for a viewer: the rows list with matched records
// folded into one merged row under the anchor id and hidden ones left out.
function applyMatchRows(rows, match, filter, here) {
  const rowsById = new Map(rows.map(row => [row.id, row]));
  const hidden = new Set();
  const shown = new Map();
  for (const group of match.groups) {
    hidden.add(group.anchor);
    for (const m of group.members) if (m.source === here) hidden.add(m.id);
    const merged = mergeGroup(match, rowsById, group, filter, here);
    if (merged) shown.set(merged.id, merged);
  }
  const out = [];
  for (const row of rows) {
    const merged = shown.get(row.id);
    if (merged) {
      if (merged.visible) out.push({ id: row.id, seq: row.seq, data: merged.data });
      continue;
    }
    if (hidden.has(row.id)) continue;
    if (scopeAllows(filter, row.data)) out.push(row);
  }
  return out;
}

// The merged record for one id that is an anchor or a member store row, or
// undefined when the id is not part of a match. A matched id the viewer may not
// see gives null.
function matchedGroup(rows, match, id, filter, here) {
  for (const group of match.groups) {
    if (group.anchor !== id && !group.members.some(m => m.source === here && m.id === id)) continue;
    const rowsById = new Map(rows.map(row => [row.id, row]));
    const merged = mergeGroup(match, rowsById, group, filter, here);
    return merged && merged.visible ? merged : null;
  }
  return undefined;
}

// Rows of one table as a viewer sees them, with match groups folded in when
// the binding carries them. Used by table reads on the hosted store.
function tableRows(schema, tableName, rows, binding, filter) {
  const list = Array.isArray(rows?.[tableName]) ? rows[tableName] : [];
  const match = binding && binding.match && binding.match.groups.length ? binding.match : null;
  if (!match) return { ...rows, [tableName]: list.filter(row => scopeAllows(filter, row.data)) };
  return { ...rows, [tableName]: applyMatchRows(list, match, filter, 'map:' + schema.tables[tableName].object) };
}

function presentRows(schema, tableName, rows) {
  if (typeof tableName !== 'string' || !Object.hasOwn(schema.tables, tableName)) {
    throw fail(400, `Unknown table "${tableName}".`);
  }
  const table = schema.tables[tableName];
  const list = Array.isArray(rows?.[tableName]) ? [...rows[tableName]] : [];
  list.sort((a, b) => (a.seq || 0) - (b.seq || 0));
  return list.map(row => {
    const out = { id: row.id };
    for (const col of Object.keys(table.columns).sort()) {
      out[col] = row.data?.[col] === undefined ? null : row.data[col];
    }
    return out;
  });
}

function validateInput(input) {
  if (!isObject(input)) throw fail(400, 'Function input must be a JSON object.');
  let text;
  try {
    text = JSON.stringify(input);
  } catch {
    throw fail(400, 'Function input must be plain JSON.');
  }
  if (Buffer.byteLength(text) > LIMITS.inputBytes) throw fail(400, 'Keep function input under 32 KB.');
  const walk = (value, depth) => {
    if (depth > 100) throw fail(400, 'Function input is nested too deeply.');
    if (typeof value === 'number' && !Number.isFinite(value)) throw fail(400, 'Numbers must be finite.');
    if (Array.isArray(value)) value.forEach(item => walk(item, depth + 1));
    else if (isObject(value)) {
      for (const [key, item] of Object.entries(value)) {
        if (key.includes('\0')) throw fail(400, 'Function input has an invalid key.');
        walk(item, depth + 1);
      }
    }
  };
  walk(input, 0);
}

function runWorker(payload) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(require.resolve('./fnworker.js'), {
      workerData: payload,
      env: {}, execArgv: [], stdout: true, stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 12 },
    });
    worker.stdout.resume();
    worker.stderr.resume();
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, fail(422, 'The server function ran too long.')), 5000);
    worker.once('message', value => finish(resolve, value));
    worker.once('error', () => finish(reject, fail(422, 'The function failed.')));
    worker.once('exit', () => finish(reject, fail(422, 'The function failed.')));
  });
}

// Run one action. The role check and the declared tables are enforced here,
// on the server, for every hosted path; ctx is built from the caller the
// server resolved, never from input.
async function callFunction({ schema, functions, name, input, rows, seq, owner, caller, app, reason, confirmed, bound, scope }) {
  const fn = Object.hasOwn(functions, name) ? functions[name] : null;
  if (!fn) throw fail(400, `This app has no server function "${name}".`);
  const who = cleanCaller(caller, owner);
  if (!callerAllowed(fn, who)) {
    throw fail(403, fn.ownerOnly || (fn.who || []).every(role => role === 'owner')
      ? "Only the app's owner can do this." : 'You cannot run this action.');
  }
  const extras = actionExtras(fn, { reason, confirmed });
  validateInput(input);
  if (fn.http) throw fail(501, 'This action calls an outside API on the Untl server and is not available on the hosted runtime yet.');
  const ctx = { user: who, app: { id: typeof app === 'string' ? app : null }, action: name, reason: extras.reason };
  const result = await runWorker({ code: fn.code, input, schema, rows: rows || {}, seq: seq || 0, bound: bound || null,
    writes: fn.writes || null, ctx, scope: scope || null });
  if (!result || result.ok !== true) {
    throw fail(result && result.kind === 'missing' ? 404 : result && result.kind === 'refused' ? 403
      : result && result.kind === 'user' ? 400 : 422,
      (result && typeof result.error === 'string' && result.error.slice(0, 300)) || 'The function failed.');
  }
  // Last line: an action that declared its tables changes no other table.
  if (fn.writes) {
    for (const table of new Set([...Object.keys(rows || {}), ...Object.keys(result.rows || {})])) {
      if (fn.writes.includes(table)) continue;
      if (JSON.stringify((rows || {})[table] || []) !== JSON.stringify((result.rows || {})[table] || [])) {
        throw fail(403, `This action may not change "${table}". Add it to the action's writes.`);
      }
    }
  }
  return {
    value: result.value === undefined ? null : result.value, rows: result.rows || {}, seq: result.seq || 0,
    seqs: result.seqs || {}, changes: Array.isArray(result.changes) ? result.changes : [],
  };
}

async function preflightFunctions(functions) {
  const codes = Object.values(functions).filter(fn => typeof fn.code === 'string').map(fn => fn.code);
  if (!codes.length) return;
  const result = await runWorker({ preflight: codes });
  if (!result || result.ok !== true) {
    const message = result && typeof result.error === 'string' ? result.error.slice(0, 300) : 'It is not valid JavaScript.';
    throw fail(400, `A server function is not valid JavaScript: ${message}`);
  }
}

// A store is pinned to the workspace that first binds it. An app sent with no
// workspace mark has nothing to pin, so its bindings are refused, never pinned to ''.
const NO_WORKSPACE = 'Shared objects on hosted apps need a workspace. Set the workspace scope on this server, then try again.';

module.exports = {
  LIMITS, fail, parseSchema, parseFunctions, Engine, presentRows,
  validateInput, callFunction, preflightFunctions,
  parseBindings, appBindings, bindingFor, bindingStore, readableBindings, NO_BINDINGS, NO_WORKSPACE, storeId,
  validName, ROLES, actionWho, callerAllowed, cleanCaller, auditEntry, actionExtras,
  parseRule, parseLocked, scopeFilter, scopeFilters, scopeAllows, scopeFill, scopedRows, companiesOf,
  parseMatch, mergeGroup, applyMatchRows, matchedGroup, tableRows,
};
