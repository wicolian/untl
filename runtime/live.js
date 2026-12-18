'use strict';

// Shared validation and limits for live records and AI steps. Used by the
// runtime Lambda, the offline memory store and the operator step route.

const LIMITS = {
  records: 2000, recordBytes: 4096, appBytes: 3000000, page: 25,
  maxPages: 12, fields: 40, recordRate: 300, stepRate: 30, claimMs: 40000,
  aiDefault: 200, aiLimits: [50, 200, 1000], stepText: 600, allText: 3000,
  stepBytes: 2048, allBytes: 6144, longText: 6000,
  feeds: 3, uses: 3, actions: 4, everyMin: 60, everyMax: 3600, everyDefault: 300,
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
  if (value === 'text' || value === 'number' || value === 'yesno' || value === 'long') return value;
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
    if (keys.some(k => !allowed.includes(k) && k !== 'use')) throw fail(400, 'An AI step has an unknown field.');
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
      if (!spec) throw fail(400, 'An output type must be text, long, number, yesno or a list of options.');
      specs[key] = spec;
    }
    const uses = validateUses(item.use, steps);
    if (uses.length && kind !== 'record') throw fail(400, 'Only a record step can use tools.');
    const step = { name, label: label.trim(), kind, auto, instruction: instruction.trim(), input: inputs, output: specs };
    if (uses.length) step.use = uses;
    steps.push(step);
  }
  return steps;
}

// Tools an app may use. Same table and rules as src/tools.rs.
const ARGS = ['arg1', 'arg2', 'arg3', 'arg4'];
// Writes to the company's own systems never run by themselves.
const CONNECTOR_WRITES = ['postgres.write', 'http.send', 'jira.create', 'jira.comment', 'jira.transition'];
const TOOLS = {
  'github.pulls': { kind: 'feed', params: [], gives: ['number', 'title', 'author', 'url', 'branch', 'draft', 'updated_at',
    'head_sha', 'additions', 'deletions', 'changed_files', 'labels', 'review_requested', 'mentioned'] },
  'github.issues': { kind: 'feed', params: [], gives: ['number', 'title', 'author', 'url', 'body', 'labels', 'updated_at'] },
  'postgres.query': { kind: 'feed', params: ['sql'], optional: ARGS, gives: ['*'] },
  'http.fetch': { kind: 'feed', params: ['endpoint'], optional: ARGS, gives: ['*'] },
  'jira.issues': { kind: 'feed', params: ['jql'], gives: ['key', 'id', 'summary', 'status', 'assignee', 'reporter',
    'priority', 'issue_type', 'labels', 'created', 'updated', 'url'] },
  'github.pull': { kind: 'read', params: ['number'] },
  'notes.read': { kind: 'read', params: [] },
  'list.rows': { kind: 'read', params: ['list'] },
  'slack.messages': { kind: 'read', params: ['query'] },
  'postgres.read': { kind: 'read', params: ['sql'], optional: ARGS },
  'http.read': { kind: 'read', params: ['endpoint'], optional: ARGS },
  'github.review': { kind: 'write', params: ['number', 'verdict', 'body'] },
  'github.comment': { kind: 'write', params: ['number', 'body'] },
  'slack.post': { kind: 'write', params: ['text'] },
  'postgres.write': { kind: 'write', params: ['sql'], optional: ARGS },
  'http.send': { kind: 'write', params: ['endpoint'], optional: ARGS },
  'jira.create': { kind: 'write', params: ['project', 'summary', 'description'], optional: ['issuetype'] },
  'jira.comment': { kind: 'write', params: ['issue', 'body'] },
  'jira.transition': { kind: 'write', params: ['issue', 'transition'] },
};

function verdictWord(text) {
  const t = String(text).trim().toLowerCase().replace(/[ -]/g, '_');
  if (['approve', 'approved', 'lgtm'].includes(t)) return 'APPROVE';
  if (['request_changes', 'changes_requested', 'changes'].includes(t)) return 'REQUEST_CHANGES';
  if (t === 'comment') return 'COMMENT';
  return null;
}

function validateWith(value, tool, steps) {
  if (value === undefined || value === null) value = {};
  if (!isObject(value)) throw fail(400, "A tool's with must be an object.");
  const spec = TOOLS[tool];
  const out = {};
  for (const [param, text] of Object.entries(value)) {
    if (!spec.params.includes(param) && !(spec.optional || []).includes(param)) throw fail(400, "A tool's with names a parameter the tool does not take.");
    if (typeof text !== 'string') throw fail(400, 'A tool parameter must be a field name, step.output or =text.');
    if (text.startsWith('=')) {
      if ([...text].length > 2001 || /[\u0000-\u001f\u007f]/.test(text)) throw fail(400, 'A fixed tool value must be at most 2000 plain characters.');
    } else if (text.includes('.')) {
      const i = text.indexOf('.');
      const earlier = steps.find(s => s.name === text.slice(0, i));
      if (!earlier || !Object.hasOwn(earlier.output, text.slice(i + 1))) throw fail(400, 'A tool parameter reads a step output that does not exist.');
    } else if (!fieldName(text)) {
      throw fail(400, 'A tool parameter must be a field name, step.output or =text.');
    }
    out[param] = text;
  }
  if (spec.params.some(p => !Object.hasOwn(out, p))) throw fail(400, 'A tool is missing a parameter in with.');
  for (let i = 2; i <= 4; i++) {
    if (Object.hasOwn(out, 'arg' + i) && !Object.hasOwn(out, 'arg' + (i - 1)))
      throw fail(400, 'Tool arguments must run from arg1 upward with no gaps.');
  }
  for (const param of ['sql', 'endpoint', 'jql']) {
    if (Object.hasOwn(out, param) && !out[param].startsWith('='))
      throw fail(400, 'A query, endpoint or JQL value must be fixed text starting with =.');
  }
  if (out.number !== undefined && (out.number.startsWith('=') || out.number.includes('.')))
    throw fail(400, 'A pull request number must come from a record field.');
  if (out.verdict !== undefined) {
    const v = out.verdict;
    let ok = false;
    if (v.startsWith('=')) ok = !!verdictWord(v.slice(1));
    else if (v.includes('.')) {
      const i = v.indexOf('.');
      const o = steps.find(s => s.name === v.slice(0, i))?.output?.[v.slice(i + 1)];
      ok = Array.isArray(o) && o.every(x => verdictWord(x));
    }
    if (!ok) throw fail(400, "A review verdict must be approve, request_changes or comment, fixed or from a step's list of options.");
  }
  return out;
}

function validateUses(value, steps) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw fail(400, "A step's use must be a list of at most 3 tools.");
  if (value.length > LIMITS.uses) throw fail(400, 'A step can use at most 3 tools.');
  const out = [];
  for (const item of value) {
    if (!isObject(item)) throw fail(400, 'Each tool a step uses must be an object.');
    if (Object.keys(item).some(k => !['tool', 'with'].includes(k))) throw fail(400, 'A tool a step uses has an unknown field.');
    if (TOOLS[item.tool]?.kind !== 'read') throw fail(400, 'A step can only use read tools: github.pull, notes.read, list.rows, slack.messages, postgres.read, http.read.');
    const use = { tool: item.tool, with: validateWith(item.with, item.tool, steps) };
    if (out.some(u => u.tool === use.tool && JSON.stringify(u.with) === JSON.stringify(use.with))) throw fail(400, 'A step uses the same tool twice.');
    out.push(use);
  }
  return out;
}

function validateFeeds(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw fail(400, 'feeds must be a list of at most 3 feeds.');
  if (value.length > LIMITS.feeds) throw fail(400, 'An app can have at most 3 feeds.');
  const out = [];
  for (const item of value) {
    if (!isObject(item)) throw fail(400, 'Each feed must be an object.');
    if (Object.keys(item).some(k => !['name', 'label', 'tool', 'with', 'key', 'every'].includes(k))) throw fail(400, 'A feed has an unknown field.');
    if (!ident(item.name, 24)) throw fail(400, 'A feed name must be lowercase letters, digits or underscores.');
    if (out.some(f => f.name === item.name)) throw fail(400, 'Feed names must be unique.');
    if (typeof item.label !== 'string' || !item.label.trim() || [...item.label.trim()].length > 40) throw fail(400, 'A feed label must be 1 to 40 characters.');
    const tool = TOOLS[item.tool];
    if (tool?.kind !== 'feed') throw fail(400, 'A feed tool must be github.pulls, github.issues, postgres.query, http.fetch or jira.issues.');
    const with_ = validateWith(item.with, item.tool, []);
    if (Object.values(with_).some(v => !v.startsWith('='))) throw fail(400, "A feed's with values must be fixed text starting with =.");
    if (item.key !== undefined && item.key !== null &&
        !(tool.gives.includes('*') ? ident(item.key, 64) : tool.gives.includes(item.key))) {
      throw fail(400, 'A feed key must be a field the feed gives, such as number.');
    }
    let every = LIMITS.everyDefault;
    if (item.every !== undefined && item.every !== null) {
      if (!Number.isInteger(item.every) || item.every < LIMITS.everyMin || item.every > LIMITS.everyMax) throw fail(400, "A feed's every must be 60 to 3600 seconds.");
      every = item.every;
    }
    const feed = { name: item.name, label: item.label.trim(), tool: item.tool, with: with_, every };
    if (item.key !== undefined && item.key !== null) feed.key = item.key;
    out.push(feed);
  }
  return out;
}

function validateActions(value, steps) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw fail(400, 'actions must be a list of at most 4 actions.');
  if (value.length > LIMITS.actions) throw fail(400, 'An app can have at most 4 actions.');
  const out = [];
  for (const item of value) {
    if (!isObject(item)) throw fail(400, 'Each action must be an object.');
    if (Object.keys(item).some(k => !['name', 'label', 'tool', 'with', 'mode'].includes(k))) throw fail(400, 'An action has an unknown field.');
    if (!ident(item.name, 24)) throw fail(400, 'An action name must be lowercase letters, digits or underscores.');
    if (out.some(a => a.name === item.name)) throw fail(400, 'Action names must be unique.');
    if (typeof item.label !== 'string' || !item.label.trim() || [...item.label.trim()].length > 40) throw fail(400, 'An action label must be 1 to 40 characters.');
    if (TOOLS[item.tool]?.kind !== 'write') throw fail(400, 'An action tool must be github.review, github.comment, slack.post, postgres.write, http.send, jira.create, jira.comment or jira.transition.');
    if (item.mode !== undefined && item.mode !== 'ask' && item.mode !== 'auto') throw fail(400, 'An action mode must be ask or auto.');
    if (item.mode === 'auto' && CONNECTOR_WRITES.includes(item.tool))
      throw fail(400, "Database, API and Jira actions always wait for the owner's confirm. Use mode ask.");
    out.push({ name: item.name, label: item.label.trim(), tool: item.tool,
      with: validateWith(item.with, item.tool, steps), mode: item.mode || 'ask' });
  }
  return out;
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

// A step result. A tool step that read a pull request keeps the head commit it
// reviewed, so an action can refuse to post once the pull request moved.
function stepEntry(op, ok, tokens) {
  const entry = ok
    ? { status: 'done', output: op.output, model: op.model || '', tokens, ms: Number(op.ms) || 0, forV: op.forV }
    : { status: 'failed', error: op.error || 'The AI reply did not match the required fields.',
        model: op.model || '', tokens, ms: Number(op.ms) || 0, forV: op.forV };
  if (ok && typeof op.head === 'string' && /^[0-9a-f]{40}$/.test(op.head)) entry.head = op.head;
  return entry;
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
  TOOLS, verdictWord, validateUses, validateFeeds, validateActions,
  stepsSummary, stepInput, allInput, parseKnown, emptyHead, stepEntry, pageOf, recordId, seqOf,
  ASSIST, validateAssistant, validateEmbed, assistantPublic, validateTurns, validateQuestion, assistInput,
};
