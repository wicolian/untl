import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { App, LogLevel } from '@slack/bolt';
import { createBridge } from './src/bridge.js';
import { ConfigError, readConfig } from './src/config.js';
import { createHandlers, registerListeners } from './src/handlers.js';

// `slack run` exports the Slack tokens itself; `npm start` reads them from .env.
const envFile = fileURLToPath(new URL('./.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

let config;
try {
  config = readConfig(process.env);
  for (const name of ['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN']) {
    if (!process.env[name]) throw new ConfigError(`${name} is not set. Use \`slack run\`, or add it to slack/.env.`);
  }
} catch (err) {
  console.error(`[untl] ${err instanceof ConfigError ? err.message : 'Could not read settings.'}`);
  process.exit(1);
}

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  appToken: process.env.SLACK_APP_TOKEN,
  socketMode: true,
  logLevel: process.env.SLACK_LOG_LEVEL === 'debug' ? LogLevel.DEBUG : LogLevel.INFO,
});

const bridge = createBridge({ bridgeUrl: config.bridgeUrl, bridgeKey: config.bridgeKey });
registerListeners(app, createHandlers({ config, bridge, logger: app.logger }));

app.error(async (error) => {
  // Log the error kind only: Slack payloads can hold user text and codes.
  app.logger.error(`[untl] listener error: ${error?.code ?? error?.name ?? 'unknown'}`);
});

try {
  await app.start();
  const limits = [config.team && 'one workspace', config.pilotChannel ? 'owner DM and one private pilot channel' : config.channel && 'one channel'].filter(Boolean).join(', ');
  app.logger.info(`[untl] Slack app running in Socket Mode${limits ? ` (limited to ${limits})` : ''}.`);
} catch (err) {
  app.logger.error(`[untl] could not start: ${err?.code ?? err?.name ?? 'unknown'}`);
  process.exit(1);
}
