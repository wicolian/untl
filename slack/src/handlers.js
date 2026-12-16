import { randomUUID } from 'node:crypto';
import { BridgeError } from './bridge.js';
import {
  ACTIONS,
  HELP_TEXT,
  decodeRef,
  errorCard,
  esc,
  requestCard,
  sharedLinkMessage,
  workingCard,
} from './blocks.js';

/** Remembers keys for a while; used to drop Slack event retries and repeat clicks. */
export class SeenSet {
  constructor({ ttlMs = 10 * 60_000, max = 2000, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs;
    this.max = max;
    this.now = now;
    this.map = new Map();
  }
  /** Returns true the first time a key is seen within the TTL. */
  add(key) {
    const t = this.now();
    for (const [k, at] of this.map) {
      if (t - at < this.ttlMs && this.map.size <= this.max) break;
      this.map.delete(k);
    }
    const at = this.map.get(key);
    if (at !== undefined && t - at < this.ttlMs) return false;
    this.map.set(key, t);
    return true;
  }
}

const MENTION = /^(?:\s*<@[A-Z0-9]+(?:\|[^>]*)?>)+/;

/** Parses "@Untl create ..." text. Returns the request, '' for "create" alone, or null. */
export function parseMention(text) {
  const rest = String(text ?? '').replace(MENTION, '').trim();
  const m = /^create\b[\s:,-]*/i.exec(rest);
  return m ? rest.slice(m[0].length).trim() : null;
}

/** Parses /untl text into {kind: 'help'|'link'|'plan', text}. */
export function parseCommand(text) {
  const t = String(text ?? '').trim();
  if (!t || /^help$/i.test(t)) return { kind: 'help', text: '' };
  const link = /^link\b\s*/i.exec(t);
  if (link) return { kind: 'link', text: t.slice(link[0].length).trim() };
  return { kind: 'plan', text: t };
}

function safeText(err) {
  return err instanceof BridgeError ? err.safeMessage : 'Something went wrong in the Untl Slack app.';
}

/**
 * @param {{config: {team: string|null, channel: string|null, privateUser?: string, pilotChannel?: string}, bridge: {call: Function}, logger?: Console, newId?: () => string}} deps
 */
export function createHandlers({ config, bridge, logger = console, newId = randomUUID }) {
  const seenEvents = new SeenSet();
  const inFlight = new Set();
  const approvedHere = new Set();
  const sharedLinks = new Set();

  function allowedRoom(channel) {
    return channel === config.channel ||
      Boolean(config.privateUser && config.pilotChannel && channel === config.pilotChannel);
  }

  function refusal(team, channel) {
    if (config.team && team !== config.team) return 'Untl is not set up for this workspace.';
    if (config.channel && !allowedRoom(channel)) return `Untl works in <#${config.channel}> only.`;
    return null;
  }

  function log(level, event, fields) {
    // Never log user text, codes or keys: only the op, ids and outcome.
    logger[level]?.(`[untl] ${event} ${JSON.stringify(fields)}`);
  }

  async function bridgeCall(op, fields) {
    try {
      const result = await bridge.call(op, fields);
      log('info', op, { requestId: fields.requestId, status: result.status });
      return { result };
    } catch (err) {
      log('warn', `${op} failed`, { requestId: fields.requestId, kind: err?.kind ?? 'error', http: err?.httpStatus ?? null });
      return { error: err };
    }
  }

  async function shareLink(client, result, ref, respond) {
    if (config.privateUser || !result.url || sharedLinks.has(ref.requestId)) return;
    sharedLinks.add(ref.requestId);
    try {
      await client.chat.postMessage({
        channel: ref.channel,
        ...(ref.threadTs ? { thread_ts: ref.threadTs } : {}),
        ...sharedLinkMessage(result, ref),
      });
    } catch (err) {
      sharedLinks.delete(ref.requestId);
      const code = err?.data?.error ?? 'error';
      log('warn', 'share failed', { requestId: ref.requestId, code });
      const hint =
        code === 'not_in_channel' || code === 'channel_not_found'
          ? 'Untl could not post the link here because it is not in this channel. Invite @Untl, or share the Open app link from your card.'
          : 'Untl could not post the link in the channel. Share the Open app link from your card.';
      await respond({ response_type: 'ephemeral', replace_original: false, text: hint }).catch(() => {});
    }
  }

  /** /untl [request] | /untl link CODE | /untl help */
  async function onCommand({ command, ack, respond }) {
    const { team_id: team, user_id: user, channel_id: channel } = command;
    if (config.privateUser && (user !== config.privateUser || team !== config.team || !allowedRoom(channel))) {
      await ack({ response_type: 'ephemeral', text: 'This Untl installation is private.' });
      return;
    }
    const blocked = refusal(team, channel);
    if (blocked) {
      await ack({ response_type: 'ephemeral', text: blocked });
      return;
    }
    const parsed = parseCommand(command.text);

    if (parsed.kind === 'help') {
      await ack({ response_type: 'ephemeral', text: config.privateUser
        ? 'Private mode. Run `/untl link CODE` using a code from Untl, then `/untl seat booking for 20 minutes`. Only you see the card. Anyone with the app link can use it.'
        : HELP_TEXT });
      return;
    }

    if (parsed.kind === 'link') {
      if (!parsed.text) {
        await ack({ response_type: 'ephemeral', text: 'Add the one-time code from Untl: `/untl link CODE`.' });
        return;
      }
      await ack({ response_type: 'ephemeral', ...workingCard('Linking your Slack account…') });
      const { result, error } = await bridgeCall('link', { team, user, channel, requestId: `link-${newId()}`, text: parsed.text });
      const payload = result
        ? result.status === 'linked'
          ? { text: `:white_check_mark: ${esc(result.message)}` }
          : { text: esc(result.message) }
        : errorCard(safeText(error), { retryHint: 'Get a new code in Untl if this one expired.' });
      await respond({ response_type: 'ephemeral', replace_original: true, ...payload });
      return;
    }

    await ack({ response_type: 'ephemeral', ...workingCard('Planning your app. Nothing is built until you approve…') });
    const requestId = `cmd-${newId()}`;
    const ref = { requestId, requester: user, channel, threadTs: null, origin: 'slash', title: '' };
    const { result, error } = await bridgeCall('plan', { team, user, channel, requestId, text: parsed.text });
    const payload = result ? requestCard(result, { ...ref, requestId: result.requestId }) : errorCard(safeText(error));
    await respond({ response_type: 'ephemeral', replace_original: true, ...payload });
  }

  /** "@Untl create ..." anywhere the bot is mentioned; the card lives in the thread. */
  async function onMention({ event, body, client }) {
    if (config.privateUser || !event?.user || event.bot_id) return;
    const eventId = body?.event_id ?? `${event.channel}:${event.ts}`;
    if (!seenEvents.add(eventId)) {
      log('info', 'duplicate event dropped', { requestId: eventId });
      return;
    }
    const team = body?.team_id ?? event.team ?? '';
    const channel = event.channel;
    const threadTs = event.thread_ts ?? event.ts;
    const ephemeral = (text) =>
      client.chat.postEphemeral({ channel, user: event.user, thread_ts: threadTs, text }).catch(() => {});

    const blocked = refusal(team, channel);
    if (blocked) {
      await ephemeral(blocked);
      return;
    }
    const request = parseMention(event.text);
    if (request === null || request === '') {
      await ephemeral('To plan an app here, mention me with `create`, for example: `@Untl create a lunch sign-up sheet`.');
      return;
    }

    let working;
    try {
      working = await client.chat.postMessage({ channel, thread_ts: threadTs, ...workingCard('Planning this app. Nothing is built until it is approved…') });
    } catch (err) {
      log('warn', 'post failed', { requestId: eventId, code: err?.data?.error ?? 'error' });
      return;
    }
    const ref = { requestId: eventId, requester: event.user, channel, threadTs, origin: 'mention', title: '' };
    const { result, error } = await bridgeCall('plan', { team, user: event.user, channel, requestId: eventId, text: request });
    const payload = result ? requestCard(result, { ...ref, requestId: result.requestId }) : errorCard(safeText(error));
    try {
      await client.chat.update({ channel, ts: working.ts, ...payload });
    } catch (err) {
      log('warn', 'update failed', { requestId: eventId, code: err?.data?.error ?? 'error' });
    }
  }

  function readAction(body, action) {
    const ref = decodeRef(action?.value);
    return {
      ref,
      channel: body?.channel?.id ?? body?.container?.channel_id,
      user: body?.user?.id ?? '',
      team: body?.team?.id ?? body?.user?.team_id ?? '',
    };
  }

  async function guard({ ref, user, team, channel }, respond, { requesterOnly }) {
    const say = (text) => respond({ response_type: 'ephemeral', replace_original: false, text }).catch(() => {});
    if (!ref) {
      await say('This card is out of date. Run `/untl` again.');
      return false;
    }
    if (config.privateUser && (user !== config.privateUser || team !== config.team ||
        !allowedRoom(channel) || ref.origin !== 'slash')) return false;
    if (channel && channel !== ref.channel) return false;
    const blocked = refusal(team, ref.channel);
    if (blocked) {
      await say(blocked);
      return false;
    }
    if (requesterOnly && user !== ref.requester) {
      await say(`Only <@${ref.requester}> can do that. They asked for this app.`);
      return false;
    }
    return true;
  }

  function replace(respond, ref, payload) {
    return respond({
      replace_original: true,
      response_type: config.privateUser || ref.origin === 'slash' ? 'ephemeral' : 'in_channel',
      ...payload,
    });
  }

  async function onApprove({ ack, body, action, respond, client }) {
    await ack();
    const info = readAction(body, action);
    if (!(await guard(info, respond, { requesterOnly: true }))) return;
    const { ref, user, team } = info;
    if (inFlight.has(ref.requestId)) {
      await respond({ response_type: 'ephemeral', replace_original: false, text: 'Already on it. The card updates when the app is ready.' }).catch(() => {});
      return;
    }
    inFlight.add(ref.requestId);
    approvedHere.add(ref.requestId);
    try {
      await replace(respond, ref, requestCard({ status: 'building', message: '', requestId: ref.requestId, title: ref.title }, ref)).catch(() => {});
      const { result, error } = await bridgeCall('approve', { team, user, channel: ref.channel, requestId: ref.requestId, text: '' });
      if (!result) {
        const hint = error?.kind === 'timeout' ? 'It may still be building. Check status in a minute.' : 'Check status, or approve again from a new request.';
        await replace(respond, ref, errorCard(safeText(error), { ref, retryHint: hint })).catch(() => {});
        return;
      }
      await replace(respond, ref, requestCard(result, ref)).catch(() => {});
      if (result.status === 'live') await shareLink(client, result, { ...ref, title: result.title || ref.title }, respond);
    } finally {
      inFlight.delete(ref.requestId);
    }
  }

  async function onStatus({ ack, body, action, respond, client }) {
    await ack();
    const info = readAction(body, action);
    if (!(await guard(info, respond, { requesterOnly: true }))) return;
    const { ref, user, team } = info;
    const { result, error } = await bridgeCall('status', { team, user, channel: ref.channel, requestId: ref.requestId, text: '' });
    if (!result) {
      await respond({ response_type: 'ephemeral', replace_original: false, text: `${safeText(error)} Try again in a moment.` }).catch(() => {});
      return;
    }
    await replace(respond, ref, requestCard(result, ref)).catch(() => {});
    // An approval that timed out here may finish later: share the link once it is live.
    if (result.status === 'live' && approvedHere.has(ref.requestId)) {
      await shareLink(client, result, { ...ref, title: result.title || ref.title }, respond);
    }
  }

  async function onClose({ ack, body, action, respond }) {
    await ack();
    const info = readAction(body, action);
    if (!(await guard(info, respond, { requesterOnly: true }))) return;
    const { ref, user, team } = info;
    const { result, error } = await bridgeCall('close', { team, user, channel: ref.channel, requestId: ref.requestId, text: '' });
    if (!result) {
      await respond({ response_type: 'ephemeral', replace_original: false, text: `${safeText(error)} The app is still open. Try Close again.` }).catch(() => {});
      return;
    }
    await replace(respond, ref, requestCard(result, ref)).catch(() => {});
  }

  /** The Open app button is a link; Slack still sends the click, which must be acknowledged. */
  async function onOpen({ ack }) {
    await ack();
  }

  return { onCommand, onMention, onApprove, onStatus, onClose, onOpen };
}

/** Wires the handlers into a Bolt app. */
export function registerListeners(app, handlers) {
  app.command('/untl', handlers.onCommand);
  app.event('app_mention', handlers.onMention);
  app.action(ACTIONS.approve, handlers.onApprove);
  app.action(ACTIONS.status, handlers.onStatus);
  app.action(ACTIONS.close, handlers.onClose);
  app.action(ACTIONS.open, handlers.onOpen);
}
