'use strict';

// Shared validation and limits for live records and AI steps. Used by the
// runtime Lambda, the offline memory store and the operator step route.

const LIMITS = {
  records: 2000, recordBytes: 4096, appBytes: 3000000, page: 25,
  maxPages: 12, fields: 40, recordRate: 300, stepRate: 30, claimMs: 40000,
  aiDefault: 200, aiLimits: [50, 200, 1000], stepText: 600, allText: 3000,
  stepBytes: 2048, allBytes: 6144,
};

function fail(status, message, code) {
  const error = Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

const ident = (s, max) => typeof s === 'string' && s.length <= max && /^[a-z][a-z0-9_]*$/.test(s);
const fieldName = s => typeof s === 'string' && s.length > 0 && s.length <= 64 &&
  s.trim() === s && !/[\u0000-\u001f\u007f]/.test(s);
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function plain(value, depth) {
  if (depth > 3) throw fail(400, 'Field values can be nested at most 3 levels deep.');
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw fail(400, 'Numbers must be finite.');
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) plain(item, depth + 1);
    return;
  }
  if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (!key || /[\u0000-\u001f\u007f]/.test(key)) throw fail(400, 'Nested object keys must be plain text.');
      plain(item, depth + 1);
    }
  }
}

function fieldBytes(fields) {
  return Buffer.byteLength(JSON.stringify(fields));
}

function validateFields(fields) {
  if (!isObject(fields)) throw fail(400, 'Fields must be a JSON object.');
  const keys = Object.keys(fields);
  if (keys.length > LIMITS.fields) throw fail(429, 'A record can have at most 40 fields.', 'live_limit');
  for (const key of keys) {
    if (!fieldName(key)) throw fail(400, 'Field names must be 1 to 64 plain characters.');
    plain(fields[key], 1);
  }
  if (fieldBytes(fields) > LIMITS.recordBytes) {
    throw fail(429, 'A record can hold at most 4 KB of fields.', 'live_limit');
  }
  return fields;
}

function specFrom(value) {
  if (value === 'text' || value === 'number' || value === 'yesno') return value;
  if (!Array.isArray(value) || value.length === 0 || value.length > 12) return null;
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || [...item].length > 80 || /[\u0000-\u001f\u007f]/.test(item)) return null;
    if (out.includes(item)) return null;
    out.push(item);
  }
  return out;
}

function validateSteps(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw fail(400, 'Steps must be a JSON array of 1 to 4 items.');
  if (value.length === 0) return [];
  if (value.length > 4) throw fail(400, 'An app can have at most 4 AI steps.');
  const steps = [];
  for (const item of value) {
    if (!isObject(item)) throw fail(400, 'Each AI step must be an object.');
    const keys = Object.keys(item);
    const allowed = ['name', 'label', 'kind', 'auto', 'instruction', 'input', 'output'];
    if (keys.some(k => !allowed.includes(k))) throw fail(400, 'An AI step has an unknown field.');
    if (allowed.some(k => !Object.hasOwn(item, k))) throw fail(400, 'An AI step is missing a required field.');
    const { name, label, kind, auto, instruction, input, output } = item;
    if (!ident(name, 24)) throw fail(400, 'A step name must be lowercase letters, digits or underscores, starting with a letter.');
    if (steps.some(s => s.name === name)) throw fail(400, 'Step names must be unique.');
    if (typeof label !== 'string' || !label.trim() || [...label.trim()].length > 40) throw fail(400, 'A step label must be 1 to 40 characters.');
    if (kind !== 'record' && kind !== 'all') throw fail(400, 'A step kind must be record or all.');
    if (typeof auto !== 'boolean') throw fail(400, 'Step auto must be true or false.');
    if (typeof instruction !== 'string' || !instruction.trim() || [...instruction.trim()].length > 1200) throw fail(400, 'A step instruction must be 1 to 1200 characters.');
    if (!Array.isArray(input) || input.length < 1 || input.length > 12) throw fail(400, 'Step input must be a list of 1 to 12 names.');
    const seen = new Set();
    const inputs = [];
    for (const text of input) {
      if (typeof text !== 'string') throw fail(400, 'Step input must be a list of names.');
      if (text.includes('.')) {
        const index = text.indexOf('.');
        const stepName = text.slice(0, index), field = text.slice(index + 1);
        const earlier = steps.find(s => s.name === stepName);
        if (!earlier || !ident(field, 24) || !Object.hasOwn(earlier.output, field)) {
          throw fail(400, 'A step input must read a field or an earlier step output.');
        }
      } else if (!fieldName(text)) {
        throw fail(400, 'Step input must be a list of field names.');
      }
      if (seen.has(text)) throw fail(400, 'Step input names must be unique.');
      seen.add(text);
      inputs.push(text);
    }
    if (!isObject(output)) throw fail(400, 'Step output must be an object of 1 to 10 fields.');
    const outputKeys = Object.keys(output);
    if (outputKeys.length < 1 || outputKeys.length > 10) throw fail(400, 'Step output must be an object of 1 to 10 fields.');
    const specs = {};
    for (const key of outputKeys) {
      if (!ident(key, 24)) throw fail(400, 'Output field names must be lowercase letters, digits or underscores.');
      const spec = specFrom(output[key]);
      if (!spec) throw fail(400, 'An output type must be text, number, yesno or a list of options.');
      specs[key] = spec;
    }
    steps.push({ name, label: label.trim(), kind, auto, instruction: instruction.trim(), input: inputs, output: specs });
  }
  return steps;
}

function stepsSummary(steps) {
  return steps.map(s => ({ name: s.name, label: s.label, kind: s.kind, auto: s.auto }));
}

function stepInput(step, fields, ai) {
  const out = {};
  for (const name of step.input) {
    if (name.includes('.')) {
      const index = name.indexOf('.');
      const earlier = name.slice(0, index), field = name.slice(index + 1);
      out[name] = ai?.[earlier]?.output?.[field] ?? null;
    } else {
      out[name] = fields?.[name] ?? null;
    }
  }
  return out;
}

function allInput(step, records) {
  const rows = [];
  let used = 0, truncated = false;
  for (const { fields, ai } of records) {
    const row = stepInput(step, fields, ai);
    const size = Buffer.byteLength(JSON.stringify(row));
    if (used + size > 400000) { truncated = true; break; }
    used += size;
    rows.push(row);
  }
  const payload = { records: rows };
  if (truncated) { payload.truncated = true; payload.total = records.length; }
  return { input: payload, count: rows.length, truncated };
}

function parseKnown(raw) {
  const known = {};
  if (typeof raw !== 'string') return known;
  for (const part of raw.split(',')) {
    const index = part.indexOf(':');
    if (index < 0) continue;
    const page = Number(part.slice(0, index).trim());
    const rev = Number(part.slice(index + 1).trim());
    if (Number.isInteger(page) && page >= 0 && Number.isInteger(rev)) known[page] = rev;
  }
  return known;
}

function emptyHead() {
  return { seq: 0, count: 0, rev: 0, pageRevs: {}, bytes: 0, used: 0, calls: 0, tokens: 0, cost: 0, failed: 0, reports: {}, claims: {} };
}

function pageOf(seq) {
  return Math.floor((seq - 1) / LIMITS.page);
}

function recordId(seq) {
  return 'r' + seq;
}

function seqOf(id) {
  const match = /^r(\d+)$/.exec(id || '');
  if (!match) return 0;
  const seq = Number(match[1]);
  return Number.isSafeInteger(seq) && seq > 0 ? seq : 0;
}


const ASSIST = {
  question: 500, turnText: 600, turns: 6, answer: 1500, sources: 8, actions: 5,
  label: 80, instruction: 1200, name: 60, suggestions: 4, suggestion: 80, origins: 5,
  recordBudget: 200000,
};

function validateAssistant(value) {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) throw fail(400, 'Assistant must be an object with name, instruction, suggestions and actions.');
  const allowed = ['name', 'instruction', 'suggestions', 'actions'];
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw fail(400, `Unknown key "${key}" in assistant. Allowed keys: name, instruction, suggestions, actions.`);
    }
  }
  const plainText = s => typeof s === 'string' && !/[\u0000-\u001f\u007f]/.test(s);
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  if (!name || [...name].length > ASSIST.name || !plainText(name)) throw fail(400, 'Assistant name must be 1 to 60 characters.');
  let instruction = '';
  if (value.instruction !== undefined && value.instruction !== null) {
    if (typeof value.instruction !== 'string' || [...value.instruction].length > ASSIST.instruction) {
      throw fail(400, 'Assistant instruction must be at most 1200 characters.');
    }
    instruction = value.instruction.trim();
  }
  const suggestions = [];
  if (value.suggestions !== undefined && value.suggestions !== null) {
    if (!Array.isArray(value.suggestions) || value.suggestions.length > ASSIST.suggestions) {
      throw fail(400, 'Assistant suggestions must be at most 4 lines.');
    }
    for (const item of value.suggestions) {
      const text = typeof item === 'string' ? item.trim() : '';
      if (!text || [...text].length > ASSIST.suggestion || !plainText(text)) {
        throw fail(400, 'Each assistant suggestion must be 1 to 80 plain characters.');
      }
      suggestions.push(text);
    }
  }
  let actions = false;
  if (value.actions !== undefined && value.actions !== null) {
    if (typeof value.actions !== 'boolean') throw fail(400, 'Assistant actions must be true or false.');
    actions = value.actions;
  }
  return { name, instruction, suggestions, actions };
}

function checkOrigin(text, hosted) {
  let local = false, rest;
  if (typeof text !== 'string') return false;
  if (text.startsWith('https://')) rest = text.slice(8);
  else if (text.startsWith('http://')) { local = true; rest = text.slice(7); }
  else return false;
  if (!rest || /[/?#@\s\u0000-\u001f\u007f]/.test(rest)) return false;
  const parts = rest.split(':');
  if (parts.length > 2) return false;
  const host = parts[0];
  if (!host || host.startsWith('.') || host.endsWith('.') || host.includes('..') ||
      !/^[A-Za-z0-9.-]+$/.test(host)) return false;
  if (!local && !host.includes('.')) return false;
  if (parts.length === 2 && !/^\d+$/.test(parts[1])) return false;
  if (local) {
    if (hosted) return false;
    return host === 'localhost' || host === '127.0.0.1';
  }
  return true;
}

function validateEmbed(value, hosted = true) {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) throw fail(400, 'Embed must be an object with origins.');
  for (const key of Object.keys(value)) {
    if (key !== 'origins') throw fail(400, `Unknown key "${key}" in embed. Allowed key: origins.`);
  }
  if (!Array.isArray(value.origins) || value.origins.length > ASSIST.origins) {
    throw fail(400, 'Embed origins must be a list of up to 5 addresses.');
  }
  const origins = [];
  for (const item of value.origins) {
    if (!checkOrigin(item, hosted)) {
      throw fail(400, 'Embed origins must be exact https addresses like https://example.com (http localhost only on a local server).');
    }
    if (origins.includes(item)) throw fail(400, 'Embed origins must be unique.');
    origins.push(item);
  }
  return { origins };
}

function assistantPublic(assistant) {
  if (!assistant) return null;
  return { name: assistant.name, suggestions: assistant.suggestions || [], actions: assistant.actions === true };
}

function validateTurns(turns) {
  if (turns === undefined || turns === null) return [];
  if (!Array.isArray(turns) || turns.length > ASSIST.turns) throw fail(400, 'Send at most 6 earlier messages.');
  return turns.map(item => {
    if (!isObject(item) || Object.keys(item).length !== 2 || !Object.hasOwn(item, 'role') || !Object.hasOwn(item, 'text')) {
      throw fail(400, 'Each earlier message needs a role and text.');
    }
    if (item.role !== 'person' && item.role !== 'assistant') throw fail(400, 'A turn role must be person or assistant.');
    if (typeof item.text !== 'string' || [...item.text].length > ASSIST.turnText) {
      throw fail(400, 'Each earlier message must be at most 600 characters.');
    }
    return { role: item.role, text: item.text };
  });
}

function validateQuestion(question) {
  if (typeof question !== 'string' || !question.trim() || [...question.trim()].length > ASSIST.question) {
    throw fail(400, 'Ask a question of 1 to 500 characters.');
  }
  return question.trim();
}

// Newest records first, then saved answers, then data rows, then links, all
// within one shared 200 KB budget. Every known field name is kept for actions.
function assistInput(records, steps, state, data, links) {
  const fields = new Set();
  for (const record of records) {
    for (const key of Object.keys(record.fields || {})) fields.add(key);
  }
  for (const step of steps || []) {
    for (const name of step.input || []) if (!name.includes('.')) fields.add(name);
  }
  const rows = [];
  let used = 0, truncated = false;
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i];
    const row = { id: record.id, fields: record.fields || {} };
    const size = Buffer.byteLength(JSON.stringify(row));
    if (used + size > ASSIST.recordBudget) { truncated = true; break; }
    used += size;
    rows.push(row);
  }
  let answers = null;
  if (isObject(state) && Object.keys(state).length > 0) {
    const size = Buffer.byteLength(JSON.stringify(state));
    if (used + size <= ASSIST.recordBudget) { answers = state; used += size; }
    else truncated = true;
  }
  const tables = [];
  if (isObject(data)) {
    for (const [name, list] of Object.entries(data)) {
      if (!Array.isArray(list) || list.length === 0) continue;
      const kept = [];
      for (const row of list) {
        const size = Buffer.byteLength(JSON.stringify(row));
        if (used + size > ASSIST.recordBudget) { truncated = true; break; }
        used += size;
        kept.push(row);
      }
      if (kept.length > 0) tables.push({ name, rows: kept, total: list.length });
      if (kept.length < list.length) break;
    }
  }
  const keptLinks = [];
  if (Array.isArray(links)) {
    for (const link of links) {
      const size = Buffer.byteLength(JSON.stringify(link));
      if (used + size > ASSIST.recordBudget) { truncated = true; break; }
      used += size;
      keptLinks.push(link);
    }
  }
  return { records: rows, total: records.length, truncated, fields: [...fields],
    answers, tables, links: keptLinks };
}

module.exports = {
  LIMITS, fail, fieldName, isObject, validateFields, fieldBytes, validateSteps,
  stepsSummary, stepInput, allInput, parseKnown, emptyHead, pageOf, recordId, seqOf,
  ASSIST, validateAssistant, validateEmbed, assistantPublic, validateTurns, validateQuestion, assistInput,
};
