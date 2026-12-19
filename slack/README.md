# Untl Slack app

The signed HTTP front door (slash commands, mentions, buttons and usage alerts)
is documented in [`docs/slack.md`](../docs/slack.md). This folder holds the
original Bolt for JavaScript app in Socket Mode for the private pilot. People plan an app in Slack, the requester approves it, and Untl
shares a link in the thread until the app closes. The app holds no data of its own: every step goes to the
private Untl backend at `POST /api/slack`.

## What people do

| In Slack | Who sees it | What happens |
|---|---|---|
| `/untl link CODE` | Only the sender | Links the Slack user to Untl with a one-time code. The code is never shown back. |
| `/untl a lunch sign-up sheet` | Only the sender | Plans the app and shows a card. Nothing is built yet. |
| `@Untl create a seating planner` | The thread | Plans the app; the card is a reply in that thread. |
| **Approve and build** | Requester only | The card shows "Building" at once, then the live link. The link is posted in the thread (or channel for `/untl`). |
| **Check status** | Requester only | Refreshes the card. |
| **Close** | Requester only, with a confirm step | Closes the link for everyone. Untl keeps the final state. |

Every click and command is acknowledged at once; slow work (approve can take up to about 110 s) updates the card
when it finishes. Repeat event deliveries and double clicks do not start a second plan or deploy.

## Private pilot

Configure `UNTL_SLACK_PRIVATE_USER`, `UNTL_SLACK_TEAM` and `UNTL_SLACK_CHANNEL` on the bot and operator, using the owner’s self-DM for the channel. The private pilot ignores mentions, enforces the sender and room on clicks, and shows the link only on the private card. Pair in the self-DM. To also use slash commands in one invited channel, set `UNTL_SLACK_PILOT_CHANNEL` to its channel ID on both the bot and the private relay. Keep the self-DM configured. Only the configured user can use this option. Approve or close the request in the same conversation where it started. The link stays on the owner's private card. Remove the optional setting on both processes and restart them to return to DM-only mode. Anyone who receives a copied link can still use it. To target the hosted Studio, set `UNTL_SLACK_HOSTED=1` on the private relay and grant it permission to invoke the Studio Lambda.

## Settings

Supply the following settings to the process or use an untracked local `.env` with restricted permissions. The operator and Bolt need the same random bridge key (at least 32 characters) and workspace and channel restrictions. Keep Slack tokens in Bolt only. Configure the [AWS runtime](../infra/README.md) before approval. Set `UNTL_SLACK_CONNECTED=1` on the operator once Bolt is running to enable the pairing panel. Unset it when taking the service down.

For a repeatable job, save a skill with a unique name in the web workspace. Run `/untl use skill "Stock check" for 2 hours`. The approval references the exact saved version. A missing or ambiguous name fails without spending inference. For a built-in example, use `@Untl create seat booking for 20 minutes`. Other requests go to Nexus Auto. Put the duration last, or specify `until YYYY-MM-DD HH:MM UTC`. The default is one day. Approval must happen within 30 minutes and before the deadline.

For synced product views, review the version beside each source on the approval card. A refresh that changes a version, or disconnecting a selected product view, invalidates a pending request. Send a new request to review the current view. Repeating a sync with the same revision leaves the card valid. An app that is already live keeps its original snapshot.

Pairing is personal. Selected fields are reused on every request until you unlink or pair again. Use public-safe demo data only. Outside the private pilot, approving a slash command posts its link in the channel.

| Variable | Needed | Meaning |
|---|---|---|
| `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN` | Yes (set by `slack run`) | Bot token (`xoxb-`) and app-level token (`xapp-`, scope `connections:write`). |
| `UNTL_SLACK_BRIDGE_KEY` | Yes | Sent as `Authorization: Bearer` to the backend. |
| `UNTL_BRIDGE_URL` | No | Default `http://127.0.0.1:4317/api/slack`. Must be https unless the host is loopback. |
| `UNTL_SLACK_TEAM` | No | Only answer in this workspace (`T…`). |
| `UNTL_SLACK_CHANNEL` | No | Primary channel. In private mode use the owner’s self-DM (`D…`). |
| `UNTL_SLACK_PILOT_CHANNEL` | No | One extra channel (`C…`) for the private owner. Requires the workspace, owner and self-DM settings. |

Bot scopes: `app_mentions:read`, `chat:write`, `commands`. No history scopes. Events: `app_mention` only.

## Run

```bash
cd slack
npm ci
slack run          # Slack CLI: installs the local manifest.json and sets the tokens
npm start          # or run directly with tokens in .env
npm test           # offline: synthetic Slack payloads, fake bridge, no network
```

## Bridge contract

Request: `{op, team, user, channel, requestId, text}`, all strings, all always sent. `op` is `link`, `plan`,
`approve`, `status` or `close`. `requestId` is the Slack `event_id` for a mention and a new id per slash request;
buttons send the plan's `requestId` back. Answer: `{message, requestId, status, title?, url?, deadline?, version?,
source?}` with `deadline` in epoch ms. Unknown statuses or shapes are shown as a safe error.

## Limits

- Request state (dedupe, in-flight approvals, links already shared) is in memory. A restart forgets it; SQLite keeps the deployment binding across restarts but a repeated delivery may post another link.
- Cards from `/untl` are private messages updated through Slack's `response_url`, which works for 30 minutes and
  5 updates per click.
- To post the link after `/untl`, the bot must be in that channel. If it is not, the requester gets a private hint and
  the link stays on their card.

## Cloud acceptance check

From the project root run `node slack/verify-cloud.mjs --live-aws` with the bridge settings above and `UNTL_SMOKE_OPERATOR` pointing to your private operator origin. This creates a disposable test workspace with synthetic records and two short-lived AWS apps. It may incur AWS charges. Use a dedicated test bridge with synthetic identities. The real Bolt event dispatcher runs against the Rust bridge with an in-memory Slack transport. Do not set a real private user in this test. No Slack credentials, model calls or actual Slack messages are involved. It checks approval, field selection, a saved skill, a real server action, closeout, result reuse and automatic expiry. The test workspace remains in the operator database. A separate authorized live workspace check is needed to verify Slack delivery.
