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
    if (!isObject(body)) throw fail(400, `tables.${name} must be an object with these keys: columns, indexes.`);
    for (const key of Object.keys(body)) {
      if (key !== 'columns' && key !== 'indexes') {
        throw fail(400, `Unknown key "tables.${name}.${key}". Allowed keys: columns, indexes.`);
      }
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
    schema.tables[name] = { columns, indexes };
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
    if (!isObject(spec)) throw fail(400, `functions.${name} must be an object with these keys: code, ownerOnly.`);
    for (const key of Object.keys(spec)) {
      if (key !== 'code' && key !== 'ownerOnly') {
        throw fail(400, `Unknown key "functions.${name}.${key}". Allowed keys: code, ownerOnly.`);
      }
    }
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
  return functions;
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
  constructor(schema, rows, seq) {
    this.schema = schema;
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

  totalRows() {
    let total = 0;
    for (const list of Object.values(this.rows)) total += list.length;
    return total;
  }

  totalBytes() {
    let total = 0;
    for (const list of Object.values(this.rows)) {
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

  checkUnique(tableName, rowId, data) {
    const table = this.schema.tables[tableName];
    for (const [col, spec] of Object.entries(table.columns)) {
      if (!spec.unique) continue;
      const value = data[col];
      if (value === null || value === undefined) continue;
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
      if (!this.list(spec.table).some(row => row.id === value)) {
        throw fail(400, `${tableName}.${col} points to a row that is not in "${spec.table}".`);
      }
    }
  }

  get(tableName, id) {
    this.table(tableName);
    if (typeof id !== 'string') return null;
    const row = this.list(tableName).find(item => item.id === id);
    return row ? this.present(tableName, row) : null;
  }

  listRows(tableName, options) {
    const table = this.table(tableName);
    const opts = options === undefined || options === null ? {} : options;
    if (!isObject(opts)) throw fail(400, 'list options must be an object.');
    for (const key of Object.keys(opts)) {
      if (!['where', 'sort', 'limit', 'offset'].includes(key)) {
        throw fail(400, `Unknown list option "${key}". Use where, sort, limit or offset.`);
      }
    }
    let rows = [...this.list(tableName)];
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
    this.table(tableName);
    const data = this.cleanInsert(tableName, values);
    if (this.totalRows() >= LIMITS.rows) throw fail(429, 'This app has reached its 2,000 row limit.');
    const size = Buffer.byteLength(JSON.stringify(data));
    if (size > LIMITS.rowBytes) throw fail(429, 'A row can hold at most 8 KB. Split long text across rows or shorten it.');
    if (this.totalBytes() + size > LIMITS.bytes) throw fail(429, 'This app has reached its 3 MB row limit.');
    this.checkUnique(tableName, null, data);
    this.checkRefs(tableName, data);
    const next = this.seq + 1;
    const id = 'r' + next;
    this.seq = next;
    const row = { id, seq: next, data };
    this.list(tableName).push(row);
    return this.present(tableName, row);
  }

  update(tableName, id, patch) {
    this.table(tableName);
    const rows = this.list(tableName);
    const row = rows.find(item => item.id === id);
    if (!row) throw fail(400, `No row with id "${id}" in "${tableName}".`);
    const data = this.cleanUpdate(tableName, row.data, patch);
    const size = Buffer.byteLength(JSON.stringify(data));
    if (size > LIMITS.rowBytes) throw fail(429, 'A row can hold at most 8 KB. Split long text across rows or shorten it.');
    const delta = size - Buffer.byteLength(JSON.stringify(row.data));
    if (this.totalBytes() + delta > LIMITS.bytes) throw fail(429, 'This app has reached its 3 MB row limit.');
    this.checkUnique(tableName, id, data);
    this.checkRefs(tableName, data);
    row.data = data;
    return this.present(tableName, row);
  }

  delete(tableName, id) {
    this.table(tableName);
    const rows = this.list(tableName);
    const index = rows.findIndex(item => item.id === id);
    if (index < 0) throw fail(400, `No row with id "${id}" in "${tableName}".`);
    for (const [otherName, other] of Object.entries(this.schema.tables)) {
      for (const [col, spec] of Object.entries(other.columns)) {
        if (spec.type !== 'ref' || spec.table !== tableName) continue;
        if (this.list(otherName).some(row => row.data[col] === id)) {
          throw fail(400, `This row is still used by ${otherName}.${col}.`);
        }
      }
    }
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

async function callFunction({ schema, functions, name, input, rows, seq, owner }) {
  const fn = Object.hasOwn(functions, name) ? functions[name] : null;
  if (!fn) throw fail(400, `This app has no server function "${name}".`);
  if (fn.ownerOnly && !owner) throw fail(403, "Only the app's owner can do this.");
  validateInput(input);
  const result = await runWorker({ code: fn.code, input, schema, rows: rows || {}, seq: seq || 0 });
  if (!result || result.ok !== true) {
    throw fail(result && result.kind === 'user' ? 400 : 422,
      (result && typeof result.error === 'string' && result.error.slice(0, 300)) || 'The function failed.');
  }
  return { value: result.value === undefined ? null : result.value, rows: result.rows || {}, seq: result.seq || 0 };
}

async function preflightFunctions(functions) {
  const codes = Object.values(functions).map(fn => fn.code);
  if (!codes.length) return;
  const result = await runWorker({ preflight: codes });
  if (!result || result.ok !== true) {
    const message = result && typeof result.error === 'string' ? result.error.slice(0, 300) : 'It is not valid JavaScript.';
    throw fail(400, `A server function is not valid JavaScript: ${message}`);
  }
}

module.exports = {
  LIMITS, fail, parseSchema, parseFunctions, Engine, presentRows,
  validateInput, callFunction, preflightFunctions,
};
