/**
 * Client for the private Untl backend route POST /api/slack.
 *
 * Request:  {op, team, user, channel, requestId, text}  (every field always sent, all strings)
 * Response: {message, requestId, status, title?, url?, deadline?, version?, source?}
 */

export const OPS = new Set(['link', 'plan', 'approve', 'status', 'close']);
export const STATUSES = new Set(['linked', 'pending', 'building', 'live', 'closed', 'failed']);

/** Per-op time limits. Approve deploys the app and may take up to ~110 s on the backend. */
export const TIMEOUTS_MS = {
  link: 15_000,
  plan: 30_000,
  approve: 115_000,
  status: 15_000,
  close: 30_000,
};

const MAX_BACKEND_TEXT = 600;

/** Bridge failure. `safeMessage` is written for the Slack user and never holds a secret. */
export class BridgeError extends Error {
  constructor(kind, safeMessage, httpStatus = null) {
    super(`bridge ${kind}${httpStatus ? ` (${httpStatus})` : ''}`);
    this.kind = kind; // 'timeout' | 'unreachable' | 'rejected' | 'invalid'
    this.safeMessage = safeMessage;
    this.httpStatus = httpStatus;
  }
}

/** Removes every secret string from a backend-supplied text before it reaches Slack. */
export function redact(text, secrets) {
  let out = String(text);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('•••');
  }
  return out.length > MAX_BACKEND_TEXT ? `${out.slice(0, MAX_BACKEND_TEXT - 1)}…` : out;
}

function asString(value) {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

function validate(body, secrets) {
  if (!body || typeof body !== 'object') return null;
  if (typeof body.message !== 'string' || typeof body.requestId !== 'string') return null;
  if (!STATUSES.has(body.status)) return null;
  const out = {
    message: redact(body.message, secrets),
    requestId: body.requestId,
    status: body.status,
  };
  if (body.status === 'failed' && body.requiresNewRequest === true) out.requiresNewRequest = true;
  if (typeof body.title === 'string' && body.title.trim()) out.title = redact(body.title.trim(), secrets);
  if (typeof body.url === 'string' && /^https?:\/\//i.test(body.url) && body.url.length <= 2000) out.url = body.url;
  if (Number.isFinite(body.deadline) && body.deadline > 0) out.deadline = body.deadline;
  if (Number.isInteger(body.version) && body.version >= 0) out.version = body.version;
  if (typeof body.source === 'string' && body.source.trim()) out.source = redact(body.source.trim(), secrets).slice(0, 80);
  return out;
}

/**
 * @param {{bridgeUrl: string, bridgeKey: string, fetchImpl?: typeof fetch, timeouts?: Record<string, number>}} options
 */
export function createBridge({ bridgeUrl, bridgeKey, fetchImpl = globalThis.fetch, timeouts = TIMEOUTS_MS }) {
  /**
   * @param {'link'|'plan'|'approve'|'status'|'close'} op
   * @param {{team: string, user: string, channel: string, requestId: string, text?: string}} fields
   */
  async function call(op, fields) {
    if (!OPS.has(op)) throw new BridgeError('invalid', 'Untl got an unknown request.');
    const payload = {
      op,
      team: asString(fields.team),
      user: asString(fields.user),
      channel: asString(fields.channel),
      requestId: asString(fields.requestId),
      text: asString(fields.text),
    };
    // A pairing code is a secret: never show it back, even if the backend repeats it.
    const secrets = [bridgeKey, op === 'link' ? payload.text : null];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeouts[op] ?? 15_000);
    let res;
    try {
      res = await fetchImpl(bridgeUrl, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${bridgeKey}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted) {
        throw new BridgeError('timeout', 'Untl did not answer in time.');
      }
      throw new BridgeError('unreachable', 'Untl is not reachable right now. Make sure the Untl workspace is running.');
    } finally {
      clearTimeout(timer);
    }

    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new BridgeError('rejected', 'Untl refused this Slack app. The bridge key does not match.', res.status);
      }
      const backendText = body && (typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : null);
      const safe = backendText && res.status < 500 ? redact(backendText, secrets) : 'Untl hit a problem with this request.';
      throw new BridgeError('rejected', safe, res.status);
    }

    const result = validate(body, secrets);
    if (!result) throw new BridgeError('invalid', 'Untl sent an answer this app does not understand.');
    return result;
  }

  return { call };
}
