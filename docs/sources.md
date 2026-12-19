# Connected sources: the catalogue

Untl keeps live business records as connected lists. The owner or a builder connects a source, previews the first
records, picks the fields apps may read and a unique key, and saves. A saved list shows on the Business map and can be
refreshed with one click.

## The catalogue (25 sources)

23 sources connect today. Two more are coming; they show as Coming, never as a connect button that fails.

| # | Source | Kind | Status |
|---|---|---|---|
| 1 | Postgres | Database connection (read-only transaction) | Live |
| 2 | MySQL | Connected list from one table (read-only transaction) | Live |
| 3 | Snowflake | Database connection (semantic view or SQL API) | Live |
| 4 | Databricks Genie | Question over a Genie space | Live |
| 5 | Google Sheets | One range from one spreadsheet | Live |
| 6 | CSV file | Upload or paste a table | Live |
| 7 | JSON | Paste or upload an array of records | Live |
| 8 | HTTP API | Internal API endpoints (existing connector) | Live |
| 9 | Jira | Issues from a Jira site (existing connector) | Live |
| 10 | GitHub | Repositories and pull requests (existing connector) | Live |
| 11 | Fireflies | Call recordings (connected list) | Live |
| 12 | Slack | Channel messages (connected list) | Live |
| 13 | HubSpot | Companies, contacts and deals with stage (connected list) | Live |
| 14 | Salesforce | Accounts, opportunities and contacts via fixed SOQL (connected list) | Live |
| 15 | Zendesk | Tickets (connected list) | Live |
| 16 | Intercom | Conversations (connected list) | Live |
| 17 | Stripe | Customers and subscriptions with a restricted key (connected list) | Live |
| 18 | Linear | Issues (connected list) | Live |
| 19 | Notion | Database rows (connected list) | Live |
| 20 | Airtable | Table rows (connected list) | Live |
| 21 | BigQuery | Up to 200 rows from one table with a service account (connected list) | Live |
| 22 | PostHog | Events summary for the last 30 days (connected list) | Live |
| 23 | Gong | Calls from the last 30 days (connected list) | Live |
| 24 | OpenAPI URL | Read GET endpoints from an OpenAPI 3 JSON document | Coming |
| 25 | MCP server | Turn one read tool on a remote MCP server into a list | Coming |

OpenAPI URL and MCP server are built in the connect flow work; until that lands they stay Coming. Mixpanel is not a
separate source today: PostHog covers the events summary.

## Rules every connected list shares

- **Owner or builder only.** The workspace owner and a builder can connect, preview, save or refresh. A viewer cannot
  connect or refresh, and another workspace cannot see the list, its status or use the key.
- **The key stays on the server.** The API key, token, restricted key, service account JSON or connection string is
  tested against the provider, then encrypted at rest (AES-256-GCM, the same key as the other connection secrets,
  `UNTL_CONNECTORS_KEY`). It is never shown again, never sent to an app, a page, the model or the hosted runtime copy.
  "Forget key" deletes it.
- **Fixed hosts only.** Each provider is called on its own fixed HTTPS host (or a validated account subdomain for
  Zendesk, and a validated Salesforce instance URL ending in `.salesforce.com`). A request cannot name another host.
  The host is resolved, checked against the private and cloud-metadata address block list, and pinned; redirects are
  refused.
- **Read only.** No source writes anything back. Every query is a fixed request chosen on the server.
- **No SQL or SOQL from the request.** Salesforce objects are an allowlist, each with one fixed SOQL query. BigQuery
  builds one fixed `SELECT` with a row cap from a validated dataset and table. MySQL reads one table from the live
  schema list inside a read-only transaction. A pull body that carries `query`, `sql` or `soql` is refused.
- **Plain errors.** A refused key, a missing scope, a missing table or a rate limit each reads as one plain sentence.
  The provider's own error text is never shown.
- **Refresh keeps your choices.** Refresh pulls again with the stored key and replaces the records. The fields and key
  you approved stay the same; a field you did not approve is never stored.
- **Limits.** At most 500 records and 40 fields per list, like every list. At most 3 connection calls at once per
  workspace. Each pull reads at most 200 records per source.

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

## HubSpot (companies, contacts, deals)

**What it reads:** up to 200 records from one of three CRM objects: `companies`, `contacts` or `deals`. Each record is
a HubSpot record on the Business map. Deals include the stage and pipeline labels, read from the deal pipelines API.

| Field | What it holds |
|---|---|
| `id` | HubSpot record id (the unique key) |
| `name` / `first_name`, `last_name` | Company or deal name, or contact name |
| `domain`, `industry`, `city`, `country`, `phone`, `employees`, `annual_revenue` | Company details |
| `email`, `title`, `company`, `lead_status` | Contact details |
| `stage`, `stage_id`, `pipeline`, `amount`, `close_date`, `deal_type`, `owner_id`, `probability` | Deal details |
| `lifecycle_stage`, `created_at`, `updated_at` | Shared lifecycle and timestamps |

**Setup:** in HubSpot, open Settings, Integrations, Private apps. Create a private app with the CRM read scopes for
companies, contacts and deals (and deal pipelines), then copy its access token (it starts with `pat-`) and paste it on
the Connections page under "HubSpot". Then pick `companies`, `contacts` or `deals`.

**Limits:** up to two pages of 100 records. Untl calls `api.hubapi.com` only.

## Salesforce (Account, Opportunity, Contact)

**What it reads:** up to 200 records from one of three objects: `Account`, `Opportunity` or `Contact`. Each object has
one fixed SOQL query on the server; a pull body cannot carry SOQL. Opportunities include stage, amount and close date.

**Fields:** `id` (the unique key), `name`, `type`, `industry`, `website`, `phone`, `billing_city`,
`billing_country`, `annual_revenue`, `employees`, `owner_id`, `created_at`, `updated_at`; for opportunities also
`account_id`, `stage`, `amount`, `close_date`, `probability`, `lead_source`; for contacts `first_name`, `last_name`,
`email`, `title`, `account_id`.

**Setup:** create a connected app or use an access token for a user that can read the three objects, then paste the
access token and the instance URL (for example `https://yourorg.my.salesforce.com`) on the Connections page under
"Salesforce". Only `*.my.salesforce.com` and `*.salesforce.com` instance URLs are accepted, over HTTPS, with no path or
query.

**Limits:** API version `v68.0`, one fixed SOQL query per pull, up to 200 records.

## Zendesk (tickets)

**What it reads:** up to 100 tickets, most recently updated first, one record per ticket. Each ticket is a Ticket on
the Business map.

**Fields:** `id` (the unique key), `subject`, `status`, `priority`, `type`, `requester_id`, `assignee_id`, `group_id`,
`organization_id`, `created_at`, `updated_at`, `tags`, `url`, `via_channel`.

**Setup:** in Zendesk Admin Center, create an API token under Apps and integrations, APIs, Zendesk API. Paste the
agent email, the API token and the subdomain only (for example `acme` from `acme.zendesk.com`) on the Connections
page under "Zendesk". Untl calls `https://<subdomain>.zendesk.com` only and uses the email/token Basic auth.

**Limits:** one page of 100 tickets per pull. Token auth is used; OAuth is not offered here.

## Intercom (conversations)

**What it reads:** up to 100 conversations, newest first, one record per conversation. Each conversation is a
Conversation on the Business map.

**Fields:** `id` (the unique key), `title`, `state`, `created_at`, `updated_at`, `source_type`, `source_subject`,
`source_body`, `author_name`, `author_email`, `assignee_id`, `team_id`, `tags`, `url`.

**Setup:** in Intercom, open Settings, Developers, and copy an access token with `read_conversations`. Paste it on the
Connections page under "Intercom". Untl sends `Intercom-Version: 2.19` and calls `api.intercom.io` only.

**Limits:** one page of 100 conversations per pull.

## Stripe (customers, subscriptions)

**What it reads:** up to 100 records from `customers` or `subscriptions`. Subscriptions include status, amount,
interval and current period.

**Fields:** customers: `id` (the unique key), `name`, `email`, `phone`, `description`, `currency`, `created_at`,
`delinquent`, `livemode`. Subscriptions: `id` (the unique key), `customer_id`, `status`, `currency`, `amount`,
`interval`, `quantity`, `created_at`, `current_period_start`, `current_period_end`, `cancel_at_period_end`.

**Setup:** in the Stripe Dashboard, open Developers, API keys, and create a restricted key with read access to
Customers and Subscriptions. Paste the restricted key (it starts with `rk_`) on the Connections page under "Stripe".
Unrestricted secret keys (`sk_`) are refused. Untl sends `Stripe-Version: 2026-12-16.endive` and calls
`api.stripe.com` only.

**Limits:** one page of 100 records per pull, GET requests only.

## Linear (issues)

**What it reads:** up to 200 issues, one record per issue. Each issue is an Issue on the Business map.

**Fields:** `id` (the unique key), `identifier`, `title`, `state`, `team`, `assignee`, `priority`, `estimate`,
`created_at`, `updated_at`, `completed_at`, `url`.

**Setup:** in Linear, open Settings, Security and access (API), and create a personal API key. Paste it on the
Connections page under "Linear". Untl calls `api.linear.app/graphql` only with the key in the `Authorization` header.

**Limits:** up to two pages of 100 issues per pull.

## Notion (database rows)

**What it reads:** up to 200 pages from one Notion database. Each page is a Notion page on the Business map. The
database is resolved to its first data source, then queried through the data source API.

**Fields:** `id` (the unique key), `created_time`, `last_edited_time`, `url`, plus one field per database property
(titles, rich text, numbers, selects, statuses, dates, checkboxes, URLs, emails, phones, people, relations, formulas
and rollups are flattened to text, numbers or true/false).

**Setup:** create an internal integration in Notion, copy its token, share the database with the integration, and
paste the token and the database id on the Connections page under "Notion". Untl sends `Notion-Version: 2026-12-01`
and calls `api.notion.com` only.

**Limits:** up to two pages of 100 rows, at most 40 fields.

## Airtable (table rows)

**What it reads:** up to 200 records from one table in one base. Each record is an Airtable record on the Business
map.

**Fields:** `id` (the unique key), `created_time`, plus one field per table field (scalars as-is, lists and objects as
JSON text).

**Setup:** in Airtable Builder hub, create a personal access token with `data.records:read` for the base, then paste
the token, the base id (starts with `app`) and the table name or id on the Connections page under "Airtable". Untl
calls `api.airtable.com` only.

**Limits:** up to two pages of 100 records, at most 40 fields.

## MySQL (one table)

**What it reads:** up to 200 rows from one table or view in one database, inside a read-only transaction with a
statement timeout. Each row is a Database row on the Business map.

**Fields:** one field per column, with the column names as labels, plus `row_number` when no column is a unique key.

**Setup:** create a read-only user (`GRANT SELECT ON yourdb.* TO 'untl_reader'@'%'`) and paste a connection string
such as `mysql://untl_reader:password@your-host:3306/yourdb` on the Connections page under "MySQL". TLS is required
for every non-local host. The host is resolved, checked against the private and metadata address block list and
pinned; private addresses are refused unless the database is on this machine for local development. Query strings in
the connection string are refused.

**Limits:** 10 second connect and statement timeout, at most 100 tables listed, one table per list, at most 200 rows.

## BigQuery (one table, fixed query)

**What it reads:** up to 200 rows from one table with one fixed `SELECT * ... LIMIT 200` built on the server. A pull
body cannot carry SQL.

**Fields:** one field per result column, with the column names as labels, plus `row_number` when no column is a unique
key.

**Setup:** in Google Cloud, create a service account with BigQuery read access (for example BigQuery Data Viewer),
create a JSON key for it, and paste the whole JSON key file on the Connections page under "BigQuery". Untl exchanges a
short-lived access token at `oauth2.googleapis.com` and calls `bigquery.googleapis.com` only.

**Limits:** one query with a 10 second server wait and a 200 row cap, at most 40 fields.

## PostHog (events summary)

**What it reads:** one record per event seen in the last 30 days, with event count, distinct people, first seen and
last seen, newest counts first, up to 100 events.

**Fields:** `event` (the unique key), `events`, `people`, `first_seen`, `last_seen`.

**Setup:** in PostHog, open Account settings, Personal API keys, and create a key with Query Read permission for the
project. Paste the key (it starts with `phx_`) and the project id on the Connections page under "PostHog", choosing
the `us` or `eu` region. Untl calls `us.posthog.com` or `eu.posthog.com` only, with one fixed HogQL summary query.

**Limits:** one query per pull, up to 100 event rows. Mixpanel is not a separate source today.

## Gong (calls)

**What it reads:** up to 200 calls from the last 30 days, one record per call.

**Fields:** `id` (the unique key), `title`, `started`, `duration_minutes`, `direction`, `primary_user_id`,
`language`, `url`.

**Setup:** in Gong, open Company settings, API, and copy the API access key and access key secret. Paste both on the
Connections page under "Gong". Untl uses Basic auth and calls `api.gong.io` only.

**Limits:** one page per pull, calls from the last 30 days.

## Coming

- **OpenAPI URL:** paste the HTTPS address of an OpenAPI 3 JSON document and pick a read GET endpoint. Built in the
  connect flow work, not yet live.
- **MCP server:** connect a remote streamable HTTP MCP server and turn one read tool into a list. Built in the connect
  flow work, not yet live.
