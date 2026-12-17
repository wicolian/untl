#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { postgres } from './postgres.mjs';

function endpoint(origin) {
  const invalid = Error('Set UNTL_OPERATOR_URL to a trusted HTTPS origin or HTTP loopback.');
  let url;
  try {
    url = new URL(origin);
  } catch {
    throw invalid;
  }
  const local =
    url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (
    (!local && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw invalid;
  return url.origin + '/api/products/sync';
}

function scalar(value) {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)))
  );
}

function record(row) {
  return row !== null && typeof row === 'object' && !Array.isArray(row);
}

function project(rows, fields) {
  if (!Array.isArray(rows) || rows.length > 500) throw Error('Expected at most 500 rows.');
  return Array.from(rows, (row) =>
    Object.fromEntries(
      fields.map((key) => {
        const value = record(row) && Object.hasOwn(row, key) ? row[key] : undefined;
        if (!scalar(value)) {
          throw Error(
            'Every row needs all configured fields with flat JSON values. Use strings for large integers.',
          );
        }
        return [key, value];
      }),
    ),
  );
}

function delivery(item) {
  return (
    record(item) &&
    [item.id, item.appId, item.appTitle, item.table].every(
      (v) => typeof v === 'string' && v.trim(),
    ) &&
    Number.isSafeInteger(item.approvedAt) &&
    item.approvedAt > 0 &&
    Array.isArray(item.rows) &&
    item.rows.length > 0 &&
    item.rows.length <= 500 &&
    item.rows.every(
      (row) => record(row) && Object.keys(row).length <= 40 && Object.values(row).every(scalar),
    )
  );
}

function liveRequest(item) {
  return (
    record(item) &&
    typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 128 &&
    typeof item.query === 'string' && item.query.length > 0 &&
    record(item.params) &&
    Object.keys(item.params).length <= 10 &&
    Object.values(item.params).every(
      (v) => v === null || typeof v === 'boolean' ||
        (typeof v === 'number' && Number.isFinite(v)) ||
        (typeof v === 'string' && v.length <= 200),
    ) &&
    Number.isSafeInteger(item.rowBudget) && item.rowBudget >= 1 && item.rowBudget <= 500 &&
    Number.isSafeInteger(item.deadline) && item.deadline > 0
  );
}

export async function sync({
  fields,
  read,
  writeFeedback,
  query,
  token = process.env.UNTL_PRODUCT_TOKEN,
  origin = process.env.UNTL_OPERATOR_URL || 'https://app.untl.fyi',
}) {
  const url = endpoint(origin);
  if (typeof token !== 'string' || !token || /\s/.test(token))
    throw Error('Set UNTL_PRODUCT_TOKEN.');
  if (
    !Array.isArray(fields) ||
    !fields.length ||
    fields.length > 40 ||
    new Set(fields).size !== fields.length ||
    !Array.from(fields).every((k) => typeof k === 'string' && k.trim())
  ) {
    throw Error('Choose 1 to 40 distinct fields.');
  }
  if (typeof read !== 'function' || typeof writeFeedback !== 'function') {
    throw Error('Provide read() and writeFeedback(delivery).');
  }
  if (query !== undefined && typeof query !== 'function') {
    throw Error('Provide query(name, params, { rowBudget }) or leave it out.');
  }

  const selection = [...fields];
  const rows = project(await read(), selection);
  const revision = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  async function post(acknowledged, ackOnly = false, live = []) {
    const body = ackOnly
      ? { rows: [], revision, acknowledged, ackOnly }
      : { rows, revision, acknowledged };
    if (live.length) body.live = live;
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(30_000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error(`Untl sync failed (HTTP ${response.status}).`);
    }
    const result = await response.json().catch(() => null);
    const queue = result?.feedback;
    const pendingLive = result?.live ?? [];
    if (
      !Number.isSafeInteger(result?.version) ||
      !Number.isSafeInteger(result?.updatedAt) ||
      !Array.isArray(queue) ||
      queue.length > 10 ||
      !queue.every(delivery) ||
      new Set(queue.map((item) => item.id)).size !== queue.length ||
      !Array.isArray(pendingLive) ||
      pendingLive.length > 5 ||
      !pendingLive.every(liveRequest) ||
      new Set(pendingLive.map((item) => item.id)).size !== pendingLive.length
    ) {
      throw Error('Invalid Untl feedback response.');
    }
    return result;
  }

  let result = await post([]);
  const acknowledged = [];
  const answered = [];
  try {
    for (const item of result.feedback) {
      const id = item.id;
      await writeFeedback(item);
      acknowledged.push(id);
    }
    if (query) {
      for (const item of result.live ?? []) {
        const started = performance.now();
        try {
          const found = await query(item.query, item.params, {
            rowBudget: item.rowBudget,
          });
          answered.push({
            id: item.id,
            rows: project(found, selection).slice(0, item.rowBudget),
            durationMs: Math.max(0, Math.round(performance.now() - started)),
          });
        } catch (error) {
          answered.push({
            id: item.id,
            rows: [],
            durationMs: Math.max(0, Math.round(performance.now() - started)),
            error: String(error?.message || error).slice(0, 300),
          });
        }
      }
    }
  } finally {
    // A later failed write must not hold up receipts for earlier commits.
    if (acknowledged.length || answered.length) {
      result = await post(
        acknowledged,
        result.supportsAckOnly === true && answered.length === 0,
        answered,
      );
    }
  }
  return {
    version: result.version,
    updatedAt: result.updatedAt,
    rows: rows.length,
    acknowledged: acknowledged.length,
    pending: result.feedback.length,
    liveAnswered: answered.length,
    livePending: (result.live ?? []).length,
  };
}

async function main([command, ...rest]) {
  if (!['once', 'watch'].includes(command) || rest.length) {
    throw Error('Usage: node sdk/untl.mjs once | watch');
  }
  const source = postgres({
    view: process.env.UNTL_VIEW,
    fields: (process.env.UNTL_FIELDS || '').split(',').map((key) => key.trim()),
  });
  const seconds = Number(process.env.UNTL_INTERVAL_SECONDS ?? 30);
  if (command === 'watch' && (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400)) {
    throw Error('Set UNTL_INTERVAL_SECONDS between 1 and 86400.');
  }
  do {
    try {
      console.log(JSON.stringify(await sync(source)));
    } catch (error) {
      if (command === 'once') throw error;
      console.error(error.message);
    }
    if (command === 'once') return;
    await sleep(seconds * 1000);
  } while (true);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
