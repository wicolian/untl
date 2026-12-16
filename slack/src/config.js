const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:4317/api/slack';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Settings error whose message is safe to print (never contains a secret value). */
export class ConfigError extends Error {}

/**
 * Reads the Untl settings from the environment.
 * Slack tokens are read by Bolt itself; this covers the Untl bridge and the optional limits.
 */
export function readConfig(env = process.env) {
  const bridgeKey = (env.UNTL_SLACK_BRIDGE_KEY ?? '').trim();
  if (!bridgeKey) {
    throw new ConfigError('UNTL_SLACK_BRIDGE_KEY is not set. Add it to slack/.env.');
  }

  const rawUrl = (env.UNTL_BRIDGE_URL ?? '').trim() || DEFAULT_BRIDGE_URL;
  let bridgeUrl;
  try {
    bridgeUrl = new URL(rawUrl);
  } catch {
    throw new ConfigError('UNTL_BRIDGE_URL is not a valid URL.');
  }
  const secure = bridgeUrl.protocol === 'https:';
  const loopbackHttp = bridgeUrl.protocol === 'http:' && LOOPBACK_HOSTS.has(bridgeUrl.hostname);
  if (!secure && !loopbackHttp) {
    // The bridge key travels as a Bearer header; plain http is only safe on this machine.
    throw new ConfigError('UNTL_BRIDGE_URL must use https, or http on 127.0.0.1 / localhost.');
  }

  const privateUser = env.UNTL_SLACK_PRIVATE_USER?.trim();
  if (privateUser && (!env.UNTL_SLACK_TEAM?.trim() || !env.UNTL_SLACK_CHANNEL?.trim().startsWith('D'))) {
    throw new ConfigError('Private Slack mode requires a workspace and a direct message channel.');
  }
  return {
    ...(privateUser ? {privateUser} : {}),
    bridgeUrl: bridgeUrl.toString(),
    bridgeKey,
    team: (env.UNTL_SLACK_TEAM ?? '').trim() || null,
    channel: (env.UNTL_SLACK_CHANNEL ?? '').trim() || null,
  };
}
