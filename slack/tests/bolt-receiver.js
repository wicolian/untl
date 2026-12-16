// Exercise the installed Bolt dispatch and serialization path. Only the
// operator bridge can use a real transport. Slack responses stay in memory.
import { strict as assert } from "node:assert";
import { App, LogLevel } from "@slack/bolt";
import { createHandlers, registerListeners } from "../src/handlers.js";

export function createReceiver({ config, bridge, user }) {
  const links = [],
    messages = [];
  const team = config.team || "TSYNTH";
  const channel = config.channel || "DSYNTH";
  const botUserId = "USYNTHBOT";
  const response_url = "https://slack.invalid/response";
  async function record(url, init) {
    const target = new URL(url);
    assert.equal(target.origin, "https://slack.invalid");
    if (target.href === response_url) {
      messages.push(JSON.parse(init.body));
    } else {
      const payload = Object.fromEntries(new URLSearchParams(init.body));
      if (payload.blocks) payload.blocks = JSON.parse(payload.blocks);
      if (target.pathname.endsWith("/chat.postMessage")) links.push(payload);
      else if (/\/chat\.(update|postEphemeral)$/.test(target.pathname))
        messages.push(payload);
      else throw Error("Unexpected method in local Slack transport");
    }
    return Response.json({ ok: true, ts: "1800000000.000200" });
  }
  const app = new App({
    receiver: { init() {}, async start() {}, async stop() {} },
    logLevel: LogLevel.ERROR,
    clientOptions: {
      slackApiUrl: "https://slack.invalid/api/",
      fetch: record,
      retryConfig: { retries: 0 },
    },
    authorize: async () => ({
      botToken: "synthetic",
      botId: "BSYNTH",
      botUserId,
      teamId: team,
    }),
  });
  registerListeners(app, createHandlers({ config, bridge, logger: {} }));
  async function intake(body) {
    let count = 0;
    await app.processEvent({
      body,
      ack: async () => {
        count++;
      },
    });
    assert.equal(count, 1, "Slack should receive one acknowledgment");
  }
  return {
    messages,
    links,
    command: (text, actor = user, room = channel) =>
      intake({
        command: "/untl",
        text,
        user_id: actor,
        team_id: team,
        channel_id: room,
        trigger_id: "synthetic.command",
        response_url,
      }),
    mention: (id, text) =>
      intake({
        type: "event_callback",
        team_id: team,
        event_id: id,
        api_app_id: "ASYNTH",
        event: {
          type: "app_mention",
          channel,
          user,
          text: "<@" + botUserId + "> " + text,
          ts: "1800000000.000100",
        },
      }),
    click: (button, actor = user, room = channel) =>
      intake({
        type: "block_actions",
        team: { id: team },
        channel: { id: room },
        user: { id: actor, team_id: team },
        trigger_id: "synthetic.click",
        response_url,
        container: { type: "message", channel_id: room },
        actions: [
          {
            type: "button",
            action_id: button.action_id,
            value: button.value,
            block_id: "actions",
            action_ts: "1800000000.000400",
          },
        ],
      }),
  };
}
