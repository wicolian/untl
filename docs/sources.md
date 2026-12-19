# Connected sources: call recordings and Slack

Untl keeps two kinds of live business records as connected lists: call recordings from Fireflies, and messages from
Slack channels. Each works like the other lists on the Connections page: the owner connects, previews the first
records, picks the fields apps may read and a unique key, and saves. A saved list shows on the Business map and can
be refreshed with one click.

Both sources share these rules:

- **Owner only.** Only the workspace owner can connect, preview, save or refresh. Another account cannot see the
  list, its status or use the key.
- **The key stays on the server.** The Fireflies API key or Slack bot token is tested, then encrypted at rest
  (AES-256-GCM, the same key as the other connection secrets, `UNTL_CONNECTORS_KEY`). It is never shown again, never
  sent to an app, a page, the model or the hosted runtime copy. "Forget key" deletes it.
- **Fixed hosts only.** Untl calls `https://api.fireflies.ai/graphql` and `https://slack.com/api/` and nothing else.
  A request cannot name another host. The host is resolved, checked against the private and cloud-metadata address
  block list, and pinned; redirects are refused.
- **Read only.** Neither source writes anything back.
- **Plain errors.** A refused key, a missing scope, a bot not in a channel or a rate limit each reads as one plain
  sentence. The provider's own error text is never shown.
- **Refresh keeps your choices.** Refresh pulls again with the stored key and replaces the records. The fields and key
  you approved stay the same; a field you did not approve is never stored.
- **Limits.** At most 500 records and 40 fields per list, like every list. At most 3 connection calls at once per
  workspace.

## Fireflies (call recordings)

**What it reads:** your 25 most recent meetings, one record per meeting. Each meeting is a Call on the Business map.

| Field | What it holds |
|---|---|
| `id` | The Fireflies meeting id (the unique key) |
| `title` | Meeting title |
| `date` | Start time, ISO 8601 UTC |
| `duration_minutes` | Length in minutes |
| `participants` | Attendee names (or emails), comma separated |
| `organizer` | Organizer email |
| `summary` | Fireflies overview (or short summary) |
| `action_items` | Action items from the summary |
| `keywords` | Keywords, comma separated |
| `transcript_excerpt` | The first ~1500 characters of the transcript, with speaker names |
| `url` | Link to the meeting in Fireflies |

**Setup:** in Fireflies, open Settings, then Developer settings, copy the API key, and paste it on the Connections
page under "Call recordings (Fireflies)". The key reads what your Fireflies user can see.

**Limits:** one GraphQL request per preview or refresh. Fireflies limits API calls per plan (the free plan allows a
small number per day), so refresh when you need fresh calls rather than on a timer.

## Slack (channel messages)

**What it reads:** messages from up to 10 channels the bot was invited to, newest first, one record per message.
Joins, leaves and other housekeeping events are skipped.

| Field | What it holds |
|---|---|
| `ts` | Slack's message timestamp (the unique key) |
| `channel` | Channel name, such as `#sales` |
| `author` | Display name of the author (or the bot name) |
| `text` | Message text, up to 4000 characters |
| `thread_ts` | The thread the message starts or belongs to, if any |
| `reply_count` | Replies in its thread |
| `permalink` | Link to the message in Slack |
| `date` | Post time, ISO 8601 UTC |
| `channel_id` | Slack channel id |

**Setup:**

1. Go to api.slack.com/apps and create an app for your workspace (From scratch).
2. Under OAuth and Permissions, add these Bot Token Scopes, then Install to Workspace:
   - `channels:read` and `channels:history` (public channels)
   - `users:read` (author names)
   - `groups:read` and `groups:history` only if you want private channels
3. Copy the Bot User OAuth Token (it starts with `xoxb-`) and paste it on the Connections page under "Slack channels".
   User tokens (`xoxp-`) are refused.
4. In each channel Untl should read, type `/invite @your-app`. Then pick the channels in Untl.

The bot never needs `chat:write`: Untl does not post.

**Limits:** up to 500 messages across the chosen channels per pull (shared evenly, at most 200 per channel), one page
of history per channel, author names for up to 100 people per pull. Slack rate-limits `conversations.history` for
apps distributed outside the Slack Marketplace; an app you create for your own workspace, as above, is not affected.
