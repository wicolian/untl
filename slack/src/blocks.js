/**
 * Block Kit for the Untl request card. One card per request; it is replaced in place as the
 * request moves pending -> building -> live -> closed (or failed).
 */

export const ACTIONS = {
  approve: 'untl_approve',
  status: 'untl_status',
  close: 'untl_close',
  open: 'untl_open',
};

const SECTION_MAX = 2900;

/** Escapes the three characters Slack mrkdwn treats as control characters. */
export function esc(text) {
  return String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function clip(text, max) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Slack date token: renders in the reader's own time zone, with a UTC fallback. */
export function slackDate(epochMs, format = '{date_short_pretty} at {time}') {
  const seconds = Math.floor(epochMs / 1000);
  const fallback = new Date(epochMs).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  return `<!date^${seconds}^${format}|${fallback}>`;
}

/**
 * Card reference carried in each button value, so any click knows the request without server state.
 * r requestId, u requester, c origin channel, t thread ts ('' for slash), o origin, n title.
 */
export function encodeRef(ref) {
  return JSON.stringify({
    r: ref.requestId,
    u: ref.requester,
    c: ref.channel,
    t: ref.threadTs ?? '',
    o: ref.origin,
    n: clip(ref.title ?? '', 80),
  });
}

export function decodeRef(value) {
  try {
    const v = JSON.parse(value);
    if (!v || typeof v.r !== 'string' || typeof v.u !== 'string' || typeof v.c !== 'string') return null;
    if (v.o !== 'slash' && v.o !== 'mention') return null;
    return {
      requestId: v.r,
      requester: v.u,
      channel: v.c,
      threadTs: typeof v.t === 'string' && v.t ? v.t : null,
      origin: v.o,
      title: typeof v.n === 'string' ? v.n : '',
    };
  } catch {
    return null;
  }
}

function button(text, actionId, value, extra = {}) {
  return { type: 'button', text: { type: 'plain_text', text, emoji: true }, action_id: actionId, value, ...extra };
}

function closeButton(value, title) {
  return button('Close', ACTIONS.close, value, {
    style: 'danger',
    confirm: {
      title: { type: 'plain_text', text: 'Close this app?' },
      text: { type: 'mrkdwn', text: `The link to *${esc(clip(title, 120))}* stops working for everyone. You keep its final state.` },
      confirm: { type: 'plain_text', text: 'Close it' },
      deny: { type: 'plain_text', text: 'Keep it open' },
      style: 'danger',
    },
  });
}

function section(text) {
  return { type: 'section', text: { type: 'mrkdwn', text: clip(text, SECTION_MAX) } };
}

function context(parts) {
  const text = parts.filter(Boolean).join('  ·  ');
  return text ? { type: 'context', elements: [{ type: 'mrkdwn', text: clip(text, SECTION_MAX) }] } : null;
}

/**
 * Builds the message payload ({text, blocks}) for a bridge result.
 * @param {{status: string, message: string, title?: string, url?: string, deadline?: number, version?: number, source?: string}} result
 * @param {{requestId: string, requester: string, channel: string, threadTs?: string|null, origin: 'slash'|'mention'}} ref
 */
export function requestCard(result, ref) {
  const title = result.title || ref.title || 'Your app';
  const value = encodeRef({ ...ref, requestId: result.requestId || ref.requestId, title });
  const who = `<@${ref.requester}>`;
  const message = esc(result.message);
  const t = `*${esc(title)}*`;
  const closes = result.deadline ? `Closes ${slackDate(result.deadline)}` : null;
  const version = Number.isInteger(result.version) ? `v${result.version}` : null;
  const source = result.source ? esc(result.source) : null;

  let text;
  let blocks;
  switch (result.status) {
    case 'pending':
      text = `${title}: plan ready. Waiting for approval.`;
      blocks = [
        section(`${t}\n${message}`),
        context([`Requested by ${who}`, `Only ${who} can approve`, closes, 'Nothing is built until then']),
        { type: 'actions', elements: [button('Approve and build', ACTIONS.approve, value, { style: 'primary' }), closeButton(value, title)] },
      ];
      break;
    case 'building':
      text = `${title}: building. This usually takes under 2 minutes.`;
      blocks = [
        section(`${t}\n:hourglass_flowing_sand: Building and deploying. This usually takes under 2 minutes.${message ? `\n${message}` : ''}`),
        context([`Approved by ${who}`, version, closes]),
        { type: 'actions', elements: [button('Check status', ACTIONS.status, value), closeButton(value, title)] },
      ];
      break;
    case 'live': {
      text = result.url ? `${title} is live: ${result.url}` : `${title} is live.`;
      const elements = [];
      if (result.url) elements.push(button('Open app', ACTIONS.open, value, { style: 'primary', url: result.url }));
      elements.push(button('Check status', ACTIONS.status, value), closeButton(value, title));
      blocks = [
        section(`${t} is live\n${message}`),
        context([version, closes, 'Anyone with the link can use it until then', source]),
        { type: 'actions', elements },
      ];
      break;
    }
    case 'closed':
      text = `${title} is closed.`;
      blocks = [section(`${t} is closed\n${message}`), context([version, 'The link no longer works', 'Final state is kept in Untl'])];
      break;
    case 'failed':
      if (result.requiresNewRequest) {
        text = result.message;
        blocks = [section(message)];
        break;
      }
      text = `${title} did not build.`;
      blocks = [
        section(`${t} did not build\n${message}`),
        context([`Requested by ${who}`, 'Check status to see if it recovered, or close it and ask again']),
        { type: 'actions', elements: [button('Check status', ACTIONS.status, value), closeButton(value, title)] },
      ];
      break;
    default:
      // 'linked' or anything unexpected never needs buttons.
      text = result.message;
      blocks = [section(message)];
  }
  return { text, blocks: blocks.filter(Boolean) };
}

/** Card shown while the bridge works, so the user sees progress at once. */
export function workingCard(line) {
  return { text: line, blocks: [context([`:hourglass_flowing_sand: ${esc(line)}`])] };
}

/**
 * Card for a bridge error. `ref` keeps Status/Close available when the request may still exist.
 */
export function errorCard(safeMessage, { ref = null, retryHint = 'Try again in a moment.' } = {}) {
  const blocks = [section(`:warning: ${esc(safeMessage)}\n${esc(retryHint)}`)];
  if (ref) {
    const value = encodeRef(ref);
    blocks.push({ type: 'actions', elements: [button('Check status', ACTIONS.status, value), closeButton(value, ref.title || 'this app')] });
  }
  return { text: `${safeMessage} ${retryHint}`, blocks };
}

/** Public thread post made only after the requester approves and the app is live. */
export function sharedLinkMessage(result, ref) {
  const title = result.title || ref.title || 'An Untl app';
  const closes = result.deadline ? ` It closes ${slackDate(result.deadline, '{date_short_pretty} at {time}')}.` : '';
  return {
    text: `${title} is live: ${result.url}`,
    blocks: [
      section(`<@${ref.requester}> shared *${esc(title)}*: <${result.url}|Open the app>.${closes}`),
      context(['No sign-in needed', 'The link stops working when the app closes']),
    ],
    unfurl_links: false,
    unfurl_media: false,
  };
}

export const HELP_TEXT = [
  '*Untl* plans a small app, builds it after you approve, and shares a link until it closes.',
  '• `/untl a sign-up sheet for Friday lunch` plans an app. Only you see the plan.',
  '• `/untl use skill "Stock check" for 2 hours` reuses one of your saved skills without a model call.',
  '• `/untl link CODE` connects this Slack account to Untl. Get the code in Untl.',
  '• `@Untl create a seating planner` plans an app in a thread.',
].join('\n');
