# Slack

Slack is a front door to Untl: create a draft app from one line, list and close
active apps, and send usage alerts to the channel the owner picks.

There are two ways Slack talks to Untl:

- **HTTP front door** (`src/slack_front.rs`): signed Slack requests to
  `/api/slack/command`, `/api/slack/events` and `/api/slack/interactions`. Use
  this for the commands and alerts below.
- **Socket Mode private pilot** (`slack/`): the Bolt app that pairs one owner
  in their self-DM and runs the approval card flow. It still works and uses
  `POST /api/slack` with the bridge key. Its setup is in
  [`slack/README.md`](../slack/README.md).

## Setup

Create a Slack app from the manifest in `slack/manifest.json`, then set:

| Variable | Needed | Meaning |
|---|---|---|
| `UNTL_SLACK_SIGNING_SECRET` | Yes for the HTTP front door | Slack signing secret. Every request is checked against it. |
| `UNTL_SLACK_BOT_TOKEN` | Yes for the HTTP front door | Bot token (`xoxb-`) used to post replies and alerts. |
| `UNTL_STUDIO_URL` | No | Public Studio address used in draft links. Default `http://127.0.0.1:4317`. |
| `UNTL_SLACK_BRIDGE_KEY` | Yes for the Socket Mode pilot | Bearer key for the private bridge. |
| `UNTL_SLACK_CONNECTED` | Set to `1` while Bolt runs | Shows the pairing panel in Studio. |

Point the Slack app at the HTTP front door:

| Slack setting | Request URL |
|---|---|
| Slash command `/untl` | `https://<your Untl host>/api/slack/command` |
| Event subscription `app_mention` | `https://<your Untl host>/api/slack/events` |
| Interactivity | `https://<your Untl host>/api/slack/interactions` |

Bot scopes: `app_mentions:read`, `chat:write`, `commands`. No history scopes.
Invite the bot to the channels where you want alerts posted.

## Pairing

In Studio, open Slack and make a one-time code, then run `/untl link CODE` in
Slack. Each workspace member pairs their own Slack account: the code records
the member's email and the workspace. Slack commands use that paired email to
look up the member's role in `src/members.rs` (`owner`, `builder`, `viewer`).
Unlink from the same Studio panel removes the workspace's Slack pairings.

## Commands

| In Slack | Who | What happens |
|---|---|---|
| `/untl <one line>` | Owner, builder | Creates a draft app and replies with a link to it in Studio and an **Open** button. |
| `@Untl create <one line>` | Owner, builder | Same draft, replied in the thread where you mentioned the bot. |
| `/untl apps` | Any paired member | Lists active apps with their end dates. |
| `/untl close <app>` | Owner, builder | Closes an active app by id, exact title or unique title prefix. |
| `/untl alerts <app> #channel` | Owner | Posts usage alerts for that app in one channel. |
| `/untl alerts <app> off` | Owner | Turns alerts off for that app. |
| `/untl link CODE` | Anyone with a code | Connects the Slack account to the Untl workspace. |
| `/untl help` | Anyone | Shows the commands. |

Draft creation is template-first. A line naming a starter opens that starter
as a Studio project: `hackathon` (hackathon, leaderboard, judging, submit
project, event portal), `sales-poc` (sales POC, POC, prospect, pipeline, deal,
account, call notes) or `admin-console` (admin console, approval, audit,
change records, ops console). Anything else goes to the normal builder and
saves an agent draft. Studio links are `#project-<id>` for a starter and
`#draft-<id>` for a builder draft.

Viewers and Slack users who are not paired to a workspace member cannot create
or close apps.

## Usage alerts

The owner picks one channel per app (`/untl alerts <app> #channel`, or
`POST /api/slack/alerts` with `{app, channel}` from Studio as a workspace
owner). Untl then posts in that channel only:

- the first time a prospect opens the app's share link;
- 24 hours before the app ends;
- when the app ends, with a one-line summary (prospect opens and saved edits).

Action alerts are not wired yet: there is no audit log route on `main`. When
the audit log route lands, action events can read it and post through the same
alert path. Until then alerts cover opens and the end of the app.

Each alert has a **Mute** button. Muting stops further alerts for that app
without changing its channel. Every alert kind is sent once per app and end
time, and a channel gets at most five alert posts a minute; anything over the
limit waits for a later open or sweep.

Studio API for the same settings (owner session):

- `GET /api/slack/alerts` returns configured alerts for the workspace.
- `POST /api/slack/alerts` with `{app, channel}` sets the channel (and unmutes);
  `{app, muted: true}` mutes; `{app, channel, muted: true}` sets both.

## Request verification

Every request to `/api/slack/command`, `/api/slack/events` and
`/api/slack/interactions` must carry Slack's `X-Slack-Request-Timestamp` and
`X-Slack-Signature` (`v0=` HMAC-SHA256 of `v0:<timestamp>:<raw body>` with
`UNTL_SLACK_SIGNING_SECRET`). Requests older or newer than five minutes are
refused, which also blocks replays. Signatures are compared in constant time.
The bot token is only sent in the `Authorization` header to Slack and is never
written to logs, errors or Slack messages.

## Tests

```bash
CC=/usr/bin/cc UNTL_LANE=slack ~/.config/untl-nexus/cargo.sh test --locked slack_front
```

The boundary tests in `src/slack_front_tests.rs` run against a local fake Slack
server. They cover unsigned and stale requests, unpaired users, builder and
viewer roles, template-first drafts, alert channel targeting, muting and the
per-channel rate limit.

## Limits

- Slack must reach the Untl host over HTTPS for the HTTP front door.
- The 24 hour warning and end summary are posted by a background sweep every
  30 seconds; an app that ends while Untl is down is reported when it restarts.
- Alerts need the bot to be a member of the chosen channel.
- Slack channel names (`#general`) are not resolved; use the channel mention
  Slack inserts (`<#C01234567|general>`) or the channel id.
