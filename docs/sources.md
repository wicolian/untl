# Connected sources: the catalogue

Untl keeps live business records as connected lists. The owner or a builder connects a source, previews the first
records, picks the fields apps may read and a unique key, and saves. A saved list shows on the Business map and can be
refreshed with one click.

## The catalogue (33 sources)

30 sources connect today. Three more are coming; they show as Coming, never as a connect button that fails.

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
| 24 | SQL Server | Up to 200 rows from one scanned table (connected list, tiberius) | Live |
| 25 | Snowflake tables | Up to 200 rows from one scanned table, key-pair auth (connected list, SQL API v2) | Live |
| 26 | Databricks SQL | Up to 200 rows from one scanned table on a SQL warehouse (connected list) | Live |
| 27 | ClickHouse | Up to 200 rows from one scanned table (connected list, official client) | Live |
| 28 | Redshift | Up to 200 rows from one scanned table (connected list, Postgres wire) | Live |
| 29 | MotherDuck | Up to 200 rows from one scanned table (connected list, Postgres endpoint) | Live |
| 30 | Trino or Starburst | Up to 200 rows from one scanned table (connected list, Trino HTTP protocol) | Live |
| 31 | OpenAPI URL | Read GET endpoints from an OpenAPI 3 JSON document | Coming |
| 32 | MCP server | Turn one read tool on a remote MCP server into a list | Coming |
| 33 | Oracle | Up to 200 rows from one scanned table | Coming |

OpenAPI URL and MCP server are built in the connect flow work; until that lands they stay Coming. Oracle stays Coming
until a maintained pure-Rust driver exists (see [Drivers](#drivers)). Mixpanel is not a separate source today: PostHog
covers the events summary.

## Drivers

Every database and warehouse source uses its official or most maintained Rust driver, with rustls (aws-lc-rs) and
no OpenSSL. The same code builds for the hosted Lambda target, `aarch64-unknown-linux-musl`.

| Source | Driver | Version | TLS |
|---|---|---|---|
| Postgres | `tokio-postgres` with `tokio-postgres-rustls` | 0.7.19, 0.13.0 | rustls 0.23.49, system roots, host name checked |
| MySQL and MariaDB | `mysql_async` (`default-rustls-no-provider`, `aws-lc-rs`) | 0.37.1 | rustls, required off this machine |
| SQL Server | `tiberius` (`tds73`, `rustls`, `chrono`) | 0.13.0 | Encryption `Required`, system roots |
| Snowflake tables | Snowflake SQL REST API v2 (`/api/v2/statements`) over `reqwest`, key-pair JWT signed with `aws-lc-rs` | reqwest 0.13.5, aws-lc-rs 1.20.0 | HTTPS only |
| BigQuery | BigQuery REST `jobs.query` over `reqwest`, service-account JWT | reqwest 0.13.5 | HTTPS only |
| Databricks SQL | Statement Execution API 2.0 (`/api/2.0/sql/statements`) over `reqwest`, personal access token | reqwest 0.13.5 | HTTPS only |
| ClickHouse | `clickhouse` (official, `rustls-tls-aws-lc`, `rustls-tls-native-roots`) on a pinned `hyper-util` client | 0.15.3 (hyper-util 0.1.22, hyper-rustls 0.27.11) | HTTPS only off this machine |
| Redshift | `tokio-postgres` (Postgres wire) | 0.7.19 | `sslmode=require` with the host name checked |
| MotherDuck | `tokio-postgres` to the Postgres endpoint `pg.<region>.motherduck.com` | 0.7.19 | Required, system roots (Let's Encrypt) |
| Trino or Starburst | Trino client REST protocol (`/v1/statement`, `nextUri` paging) over `reqwest` | reqwest 0.13.5 | HTTPS only off this machine |
| Oracle | Coming | | |

**Why Oracle is Coming.** The `oracle` and `sibyl` crates need Oracle's C client (OCI or ODPI-C), which the hosted
Lambda does not carry. The only pure-Rust driver, `oracle-rs` 0.1.7, has one maintainer, a 0.1 version and no release
since 2026-03-24. Untl does not put customer credentials behind it yet.

**Why Snowflake has two rows.** The older Snowflake source (row 3) reads a semantic view once with an OAuth token you
paste. Snowflake tables (row 25) is a connected list: a key pair is sealed, the schema is scanned, and the list can be
refreshed.

## Rules every database and warehouse source shares

These hold for SQL Server, Snowflake tables, Databricks SQL, ClickHouse, Redshift, MotherDuck and Trino, on top of the
rules below.

- **Read-only access.** Each setup creates a read-only user or role (below). The fixed query also runs read only
  where the database allows it: a read-only transaction on Redshift, `readonly=2` on ClickHouse, a rolled-back
  transaction with a lock timeout on SQL Server.
- **One fixed query, no SQL from the request.** Connect scans the schema: table and column names only, at most 100
  tables and 80 columns each, never rows. A pull names one table from that scan (`{"table": "schema.table"}`) and
  nothing else; a body with `sql`, `query`, `statement` or any other field is refused before Untl calls the database.
  The query is one `SELECT * FROM <schema>.<table> LIMIT 200` (`SELECT TOP (200)` on SQL Server) with both names
  quoted for the dialect. A table whose name holds a quote, bracket, backtick, backslash, dot, semicolon or control
  character is never offered.
- **Timeouts and caps.** 10 second connect timeout, 10 second statement timeout for a table read (20 seconds for the
  schema scan), 200 rows and 1 MB per read, 4000 characters per value, 40 fields per list.
- **Fixed or checked hosts.** Snowflake hosts must end in `snowflakecomputing.com` (no `privatelink`), Databricks
  hosts must be a Databricks workspace host, and MotherDuck is always `pg.<region>.motherduck.com`. Every host,
  including a SQL Server, Redshift, ClickHouse or Trino host you name, is resolved, checked against the private and
  cloud-metadata block list and pinned before Untl connects. Private addresses are refused on the hosted service;
  a local server allows only a database on the same machine.
- **TLS off this machine.** Plain text is allowed only for a database on the same machine as a local server.
- **Credentials stay sealed.** The password, private key or token is tested, then sealed with the connection key
  (`UNTL_CONNECTORS_KEY`). Pages see the host, the database and the scanned table names, never the credential.
- **Schema for the table picker.** `POST /api/connected/<source>/schema` returns the stored scan (label, tables,
  columns). It is a POST under `/api/connected`, so only the owner or a builder can call it; a viewer gets 403.
  Connect again to scan again.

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
  schema list inside a read-only transaction. The database and warehouse sources read one table from the schema
  scanned at connect time. A pull body that carries `query`, `sql` or `soql` is refused.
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

The bot never needs `chat:write`: Untl does not post, and it never asks for direct message scopes (`im:*`, `mpim:*`):
when Slack lists those in a missing-scope error, Untl names only the channel scopes it reads. Authors are shown as
display names; if Slack cannot return names, Untl asks for `users:read` instead of showing member ids.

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

**Fields:** `id` (the unique key), `identifier`, `title`, `description`, `state`, `team`, `assignee`, `project`,
`labels`, `priority` (Urgent, High, Medium, Low, No priority), `estimate`, `created_at`, `updated_at`,
`completed_at`, `url`.

**Team filter:** pick one team (`GET /api/connected/linear/teams` lists the workspace's teams) or all teams. The
saved list keeps the team filter when it refreshes.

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
last seen, newest counts first, up to 100 events. Or, with group analytics, one record per company or group (group
type index 0 to 4, 0 is usually companies) with the same counts.

**Fields:** `event` (the unique key), `events`, `people`, `first_seen`, `last_seen`. For the group summary: `company`
(the group key, the unique key), `events`, `people`, `first_seen`, `last_seen`.

**Setup:** in PostHog, open Account settings, Personal API keys, and create a key with Query Read permission for the
project. Paste the key (it starts with `phx_`) on the Connections page under "PostHog", choosing the `us` or `eu`
region. Untl lists the projects the key can read (`GET /api/connected/posthog/projects`) and calls `us.posthog.com`
or `eu.posthog.com` only, with one fixed HogQL summary query.

**Limits:** one query per pull, up to 100 rows. Mixpanel is not a separate source today.

## Gong (calls)

**What it reads:** up to 200 calls from the last 30 days, one record per call.

**Fields:** `id` (the unique key), `title`, `started`, `duration_minutes`, `direction`, `primary_user_id`,
`language`, `url`.

**Setup:** in Gong, open Company settings, API, and copy the API access key and access key secret. Paste both on the
Connections page under "Gong". Untl uses Basic auth and calls `api.gong.io` only.

**Limits:** one page per pull, calls from the last 30 days.

## Postgres (database connection)

**TLS:** required for every host that is not this machine. Since this branch the connection string cannot weaken
it: `sslmode=disable` and `sslmode=prefer` are raised to `require` for any host other than `localhost` or a loopback
address, because they would let a network path read the password and the rows. The certificate chain and the host
name are always checked (rustls, system roots). The host is resolved, checked and pinned as before.

**Setup:** create a read-only role (`CREATE ROLE untl_reader LOGIN PASSWORD '...'; GRANT USAGE ON SCHEMA public TO
untl_reader; GRANT SELECT ON ALL TABLES IN SCHEMA public TO untl_reader;`) and paste its connection string. Apps
read through the read guard inside a read-only transaction with a 5 second statement timeout.

## SQL Server (one table)

**What it reads:** up to 200 rows from one table or view in one database, `SELECT TOP (200) *`, inside a transaction
that is always rolled back, with a 5 second lock timeout and a 10 second command timeout.

**Setup:** create a login and a user in the database with read access only:

```sql
CREATE LOGIN untl_reader WITH PASSWORD = '<strong password>';
USE yourdb;
CREATE USER untl_reader FOR LOGIN untl_reader;
ALTER ROLE db_datareader ADD MEMBER untl_reader;
```

Paste the host, port (default 1433), database, user and password on the Connections page under "SQL Server". TLS
(encryption `Required`) is used for every host that is not this machine, and the certificate must chain to a public
root and match the host name. Azure SQL works with the Proxy connection policy; a redirect to another server is
refused. Named instances (SQL Browser) are not used: give the instance's port.

## Snowflake tables (key pair)

**What it reads:** up to 200 rows from one table or view, through the SQL API v2 with a key-pair JWT. One statement
per request (`MULTI_STATEMENT_COUNT=1`), a 10 second statement timeout, and only the first result partition.

**Setup:**

1. Make a key pair: `openssl genrsa 2048 | openssl pkcs8 -topk8 -inform PEM -out untl_key.p8 -nocrypt`, then
   `openssl rsa -in untl_key.p8 -pubout -out untl_key.pub`.
2. Create a read-only role and user, and register the public key:

```sql
CREATE ROLE untl_reader;
GRANT USAGE ON WAREHOUSE reporting TO ROLE untl_reader;
GRANT USAGE ON DATABASE analytics TO ROLE untl_reader;
GRANT USAGE ON ALL SCHEMAS IN DATABASE analytics TO ROLE untl_reader;
GRANT SELECT ON ALL TABLES IN DATABASE analytics TO ROLE untl_reader;
GRANT SELECT ON ALL VIEWS IN DATABASE analytics TO ROLE untl_reader;
CREATE USER untl_reader TYPE = SERVICE DEFAULT_ROLE = untl_reader RSA_PUBLIC_KEY = '<untl_key.pub without the header lines>';
GRANT ROLE untl_reader TO USER untl_reader;
```

3. Paste the account host (for example `org-account.snowflakecomputing.com`), the user, the private key (the
   unencrypted PKCS#8 `untl_key.p8`), the warehouse, the database and, if you like, the role on the Connections page
   under "Snowflake tables". An encrypted key is refused.

## Databricks SQL (one table)

**What it reads:** up to 200 rows from one table in one Unity Catalog catalog, through the Statement Execution API
2.0 on a SQL warehouse: `wait_timeout` 10 seconds with `on_wait_timeout=CANCEL`, `row_limit` 200, `byte_limit` 1 MB,
inline JSON results.

**Setup:** use a service principal (or a user) that can only read: `GRANT USE CATALOG ON CATALOG main TO
untl_reader; GRANT USE SCHEMA, SELECT ON SCHEMA main.sales TO untl_reader;` and `CAN USE` on the SQL warehouse.
Create a personal access token for it, then paste the workspace host, the token, the SQL warehouse id (from its
Connection details) and the catalog on the Connections page under "Databricks SQL". Databricks Genie (row 4) stays
for questions in plain words.

## ClickHouse (one table)

**What it reads:** up to 200 rows from one table, with the official `clickhouse` client over HTTPS. The session is
read only (`readonly=2`), with `max_execution_time=10`, `max_result_rows=200`, `max_result_bytes=1000000` and
`result_overflow_mode=break`. Table names are bound as identifiers by the client.

**Setup:**

```sql
CREATE USER untl_reader IDENTIFIED BY '<strong password>';
GRANT SELECT ON yourdb.* TO untl_reader;
```

Do not give the user a `readonly=1` settings profile: Untl sets `readonly=2` itself, and `readonly=1` refuses that.
Paste the HTTPS address (for ClickHouse Cloud, `https://<id>.<region>.clickhouse.cloud:8443`), the user, the password
and the database on the Connections page under "ClickHouse".

## Redshift (one table)

**What it reads:** up to 200 rows from one table or view over the Postgres wire, inside `BEGIN READ ONLY` with
`statement_timeout` 10 seconds, then rolled back.

**Setup:** `CREATE USER untl_reader PASSWORD '<strong password>'; GRANT USAGE ON SCHEMA public TO untl_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO untl_reader;`. Paste the endpoint host (provisioned
`*.redshift.amazonaws.com` or Serverless `*.redshift-serverless.amazonaws.com`), the port (default 5439), the
database, the user and the password on the Connections page under "Redshift". TLS is required and the certificate is
checked against the system roots (Redshift uses Amazon Trust Services certificates). The cluster must be publicly
accessible from the hosted service, or reached by a local server on the same machine.

## MotherDuck (one table)

**What it reads:** up to 200 rows from one table in one MotherDuck database, through MotherDuck's Postgres endpoint
(`pg.<region>.motherduck.com:5432`, user `postgres`, TLS required). The endpoint takes no `SET` or transaction
settings, so the read is bounded by a 12 second client timeout and the fixed `LIMIT`.

**Setup:** in MotherDuck, create a **read scaling token** (it is read only) under Settings, Access tokens. Paste the
token, the region (for example `us-east-1-aws`) and the database name on the Connections page under "MotherDuck".

## Trino or Starburst (one table)

**What it reads:** up to 200 rows from one table in one catalog, with the Trino client protocol: `POST
/v1/statement`, then the `nextUri` pages, each of which must be on the same host, port and scheme. The session sets
`query_max_execution_time=10s`; when 200 rows or 1 MB are read, the query is cancelled.

**Setup:** give a user read-only access to the catalog in your access control (for Starburst, a role with `SELECT`
on the catalog's schemas, no `INSERT`, `DELETE` or `CREATE`). Paste the HTTPS address (for example
`https://trino.example.com` or your Starburst Galaxy cluster), the user, the password (sent with HTTP Basic auth over
HTTPS; leave it empty for a server with no password) and the catalog on the Connections page under "Trino".

## How the drivers are tested

`cargo test` runs the boundary tests in `src/warehouses_tests.rs` for every driver: the credential never reaches a
page and is sealed at rest; private and cloud-metadata addresses are refused before any connection; a pull body with
SQL, or a table that was not scanned, is refused before Untl calls the database; a viewer cannot connect, read the
schema or pull; another workspace cannot pull or refresh. Snowflake and Databricks run against a fake API on this
machine. The other drivers run against real databases in Docker when `UNTL_DB_TESTS=1` is set:

```sh
docker run -d --name untl-drv-pg -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=test-admin-pw postgres:17-alpine
docker run -d --name untl-drv-mysql -p 127.0.0.1:53306:3306 -e MYSQL_ROOT_PASSWORD=test-admin-pw -e MYSQL_DATABASE=app mysql:8.4
docker run -d --name untl-drv-mssql -p 127.0.0.1:51433:1433 -e ACCEPT_EULA=1 -e MSSQL_SA_PASSWORD='Test-admin-pw1' mcr.microsoft.com/azure-sql-edge
docker run -d --name untl-drv-ch -p 127.0.0.1:58123:8123 -e CLICKHOUSE_USER=admin -e CLICKHOUSE_PASSWORD=test-admin-pw -e CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1 clickhouse/clickhouse-server
docker run -d --name untl-drv-trino -p 127.0.0.1:58080:8080 trinodb/trino
UNTL_DB_TESTS=1 cargo test --locked warehouses
docker rm -f untl-drv-pg untl-drv-mysql untl-drv-mssql untl-drv-ch untl-drv-trino
```

These passwords are made up for the throwaway containers. Redshift and MotherDuck are tested on the Postgres
container (MotherDuck's fixed host is pointed at it in the test), SQL Server on Azure SQL Edge.

## Coming

- **OpenAPI URL:** paste the HTTPS address of an OpenAPI 3 JSON document and pick a read GET endpoint. Built in the
  connect flow work, not yet live.
- **MCP server:** connect a remote streamable HTTP MCP server and turn one read tool into a list. Built in the connect
  flow work, not yet live.
- **Oracle:** waits for a maintained pure-Rust driver; see [Drivers](#drivers).
