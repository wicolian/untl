# The connect flow: first data in under 60 seconds

Untl connects a tool once to the workspace's business map, and every app and agent borrows it, each with its own data grant. This page documents how a workspace gets its first source: the job it picks after sign-up, the suggested sources, databases, OpenAPI and MCP sources, the sample dataset, map naming and source health.

## The job

After sign-up the workspace picks what it will build first: Sales POC, Partner portal, Ops console, or Something else. It is stored on the workspace with `POST /api/workspace/job` and read with `GET /api/workspace/job` (a builder may change it; a viewer may read it). The Connections page then shows the six most likely sources for that job first, and the full catalogue, with search, below.

- Sales POC: HubSpot, Salesforce, Postgres, Snowflake, Google Sheets, your product API.
- Partner portal: HubSpot, Salesforce, Stripe, Postgres, Google Sheets, your product API.
- Ops console: Postgres, Snowflake, Zendesk, Linear, Slack, your product API.
- Something else: Postgres, Google Sheets, CSV file, Slack, your product API, MCP server.

Sources Untl cannot connect yet show **Request**, never a fake connect button. Requesting records the ask (`POST /api/sources/request`); the workspace owner can see which sources were requested.

## Databases

Pick an engine: Postgres, MySQL or Snowflake.

**Make me a read-only user** shows a ready SQL snippet per engine with a strong password generated in the browser (change it in the snippet if you like). Run it once as a database admin; it creates a user that can only read.

**Paste a connection string** runs a live test and a schema scan, then shows what was found. Only the connection label and table and column names are kept in the clear; the credential is encrypted at rest (AES-256-GCM, `UNTL_CONNECTORS_KEY`) and never returned to a page.

- **Postgres**: paste the connection string. Tested live and scanned through the existing Postgres connector, which runs reads inside a read-only transaction with a statement timeout.
- **Snowflake**: account host, user, password and database (warehouse and role optional). Tested through Snowflake's SQL API and the schema read from `<database>.INFORMATION_SCHEMA.COLUMNS`.
- **MySQL**: the read-only user snippet works today; the live test is not built yet, so no test button is shown. Until it is, connect a MySQL-backed API through an OpenAPI URL or an MCP server, or use the sample dataset.

**Private addresses, in plain words.** Untl's server can reach only public addresses. A database on `10.x`, `172.16-31.x`, `192.168.x`, `localhost`, a link-local address or a cloud metadata address is refused with an explanation: use a public endpoint, allow this server's address through your firewall, or connect through an OpenAPI URL or an MCP server. Cloud metadata addresses are refused always.

## OpenAPI URL as a source

Paste the https address of an OpenAPI 3 JSON document (JSON only, not YAML; use the JSON address your API publishes). With an optional bearer token, Untl reads the document and lists the GET endpoints that return an array of records:

- endpoints with a required path or query parameter are not listed (they cannot be called with no arguments);
- an array of objects is read directly; an object that holds an array of records (a common list wrapper such as `data`, `items`, `results` or `records`, also nested one level as in `data.items`) is read through that property;
- a document with no response schema still lists its GET endpoints; the live answer is inspected when a sample is fetched;
- fields come from the schema, or from the first records when the schema has none;
- when an answer holds more than one list and no common wrapper, Untl asks which list path to read.

The bearer token stays in the form when a read fails, so it can be fixed without pasting it again. Pick one endpoint, review the records like any list, and save. The connection (address and token) stays on the server; refresh the fields by connecting again. At most 500 records and 40 fields per list.

## MCP server as a source

Paste the https address of a remote MCP server that speaks streamable HTTP (the 2025-03-26 / 2025-06-18 transport), with an optional bearer token, or sign in with OAuth. OAuth follows the MCP authorization spec: protected resource metadata (from the 401 `WWW-Authenticate` header or the well-known address), authorization server metadata (RFC 8414, with OpenID Connect discovery as a fallback), dynamic client registration when the server offers it, and PKCE S256 with the `resource` parameter (RFC 8707). Every discovery and token address is fetched under the same egress rules as the MCP server. Tokens are sealed with the connection secrets; the access token refreshes before expiry and once on a refusal. A server with no registration endpoint can use a pre-registered client id from `UNTL_MCP_OAUTH_CLIENT_ID`. Untl opens a session (`initialize`), lists its tools and resources, and shows the read tools: a tool whose name clearly changes data (create, delete, update, remove, ...) is not listed, unless the server marks it `readOnlyHint: true`. A tool that needs a required argument that is not a plain value cannot be used with fixed arguments and is not listed.

Pick a read tool, fill fixed values for its arguments if it needs any, and the tool's JSON result becomes a list: an array of objects, an object with one array of records, or one object. Write tools are never called. Sessions are closed with a DELETE when the call is done.

## Connected-list sources

Twelve sources connect as refreshable lists through the same card pattern as Fireflies and Slack: the card shows the setup steps (with the minimum scopes or the read-only grant), the credential fields, a live Test connection, a preview of the first records, then the usual field review and save. After connecting, the card picks the list to read (an object such as HubSpot deals, a Notion database, an Airtable table, a MySQL table, a BigQuery dataset and table, a PostHog project) and the saved list refreshes with one click.

- **HubSpot**: private app token (`pat-`), object companies, contacts or deals.
- **Salesforce**: access token and instance URL (`*.my.salesforce.com` or `*.salesforce.com`), object Account, Opportunity or Contact.
- **Zendesk**: subdomain, agent email and API token.
- **Intercom**: access token with read_conversations.
- **Stripe**: restricted key (`rk_`), customers or subscriptions.
- **Linear**: personal API key, optional team filter (`GET /api/connected/linear/teams`), issues with labels, project and description.
- **Notion**: integration token and database id.
- **Airtable**: personal access token, base id and table.
- **MySQL**: connection string for a read-only user, one table (the table list comes from `GET /api/connected/mysql/tables`).
- **BigQuery**: service account JSON key, dataset and table.
- **PostHog**: personal API key (`phx_`), region us or eu, project picked from the list the key can read (`GET /api/connected/posthog/projects`), summary per event or per company or group (group analytics).
- **Gong**: API access key and secret.

The rules, routes and fields are in `docs/sources.md`. Health reports each of them as saved (checked when records are pulled), like Slack and Fireflies.

## Source logos

Every source card shows the source's official logo, bundled at build time and never hotlinked. Logos come from the `simple-icons` npm package (CC0-1.0) in its brand colour. Brands that are not in simple-icons are saved as official vendor artwork in `web/src/assets/logos/`, each file naming its source URL in a comment (Salesforce, Slack, Pipedrive, Oracle, MotherDuck, SQL Server, Amazon Redshift, Chargebee, Gong, Amplitude, Fireflies and the Freshworks mark for Freshdesk). Where a brand colour has poor contrast on the light or dark panel (below 2.2:1), the logo switches to the monochrome ink colour for that theme. `web/src/SourceLogo.tsx` renders any logo by source id; `web/src/logos.ts` maps ids to artwork and colour.

## Egress rules, the same for both

The OpenAPI and MCP sources follow the HTTP connector's egress rules:

- **https only.** No plain http, no user name or password in the address, no query string or fragment (so the stored address can be shown without hiding a secret in it).
- **Resolve, then block, then pin.** The host is resolved, every address is checked against the private and cloud-metadata block list, and the checked address is pinned for the request, so a second lookup cannot point elsewhere.
- **No redirects.** Any 3xx answer is refused with a plain message. Enter the final address.
- At most 2 MB per answer, 20 seconds per call, 3 connection calls at once per workspace.

Tokens are tested when the connection is saved, sealed with the other connection secrets, and never returned to a page, a record, the model prompt or the hosted runtime copy. "Forget" is the remove route for the source (`POST /api/sources/openapi/remove`, `POST /api/sources/mcp/remove`).

## Sample SaaS dataset

"No data yet? Use a sample SaaS dataset" loads five linked lists at once: Account, Contact, Deal (with stage), Ticket and Product usage. Eight fictional companies, their people, deals across stages, support tickets and three weeks of product usage, all linked by `account_id`, all synthetic. It loads once; a second attempt says the sample is already loaded. A workspace with its own data is never touched.

## Map naming in 30 seconds

After a source connects, Untl proposes the object names (Account, Deal, Ticket) and the links, written as sentences: "Account has many Deals". One **Looks right** button confirms them. The names and links stay editable afterwards on the Connections page.

## Health, always visible

`GET /api/sources/health` checks every configured source live and returns one status per source: ok, expired (the saved sign-in was refused), failing (the source did not answer) or schema_changed (the tables, columns, endpoints or tools differ from what was saved). Postgres, Snowflake, the HTTP API, Jira, the OpenAPI source and the MCP server are checked live; GitHub, Slack and Fireflies report their saved state. Labels only: no credential, no row values.

The dot lives in `web/src/SourceHealth.tsx` (`HealthDot`, `useSourceHealth`) so any page can show a source's health the same way. On Connections, **Check again** runs the live checks once more.

## Roles

Connecting sources, picking the job and loading the sample are builder work: a builder or the owner may do them, a viewer may read health and statuses only. The route policy is in `src/members.rs` (`BUILDER_WRITES`).


## Outside APIs in apps: the API card and named HTTP actions

When a build needs an outside HTTPS API (a bank, a Google API, any REST service), the builder never puts keys or the URL in the page. The chat asks for it inline (the API card, same pattern as the data card):

1. `POST /api/builds/ask` returns an `api` ask when the request names an API or a URL and no HTTP connection is saved yet. The card asks for the base URL, the secret (and its header name), the method and the request path; `{name}` in the path becomes an input the page passes.
2. The card answers `POST /api/connections/http/quick` with `{ url, secret, header?, method?, path? }`. The server builds a one-endpoint HTTP connector (endpoint `call`), seals the secret with AES-256-GCM (`UNTL_CONNECTORS_KEY`) and stores only the host label and endpoint list in the clear. No live call is made and the secret is never returned in any response, page, record, model prompt or hosted runtime copy.
3. The builder declares a named action in `src/untl.json` `functions` with the usual action keys plus `http`:

```json
"functions": {
  "fetch_post": {
    "label": "Fetch post",
    "who": "anyone",
    "writes": [],
    "reason": false,
    "http": { "endpoint": "call" }
  }
}
```

`label`, `who` (`anyone`, or `owner`, `builder`, `viewer`, `user`, `guest`), `writes`, `reason` and `confirm` work as for any named action (docs/actions.md). An HTTP action has `http` instead of `code`. The page calls it with `await call("fetch_post", { id: 1 })` (or the generated typed wrapper in `src/actions.ts`). A GET action returns the API's JSON to the page; POST, PUT, PATCH and DELETE return `{ ok: true, result }` and should use `who: ["owner"]` and `reason: true` when they change something outside.

Server side, the action runs at the named action routes (`/api/apps/{id}/fn/{name}`, `/api/share/{token}/fn/{name}`, `/api/site/fn/{name}`):

- The caller is resolved on the server (Studio session role or link guest / signed-in person) and checked against `who`; a guest cannot call an owner-only API action (`403 Only the app's owner can do this.`). Reason and confirm are checked and every call is audited with its caller and reason.
- The HTTP connector uses the saved base URL and secret. Egress is https only (no plain http), no user or password in the address, resolve-then-block-then-pin (private, link-local, shared and cloud metadata addresses refused), no redirects to any other host (`3xx` answers are refused), 10 s timeout and 1 MB answer cap. Parameters are percent-encoded, so a value can never change the host or climb out of the declared path. No secret reaches the model prompt, the page or the audit log.

Hosted note: the hosted runtime accepts the `http` action shape in validation but does not yet forward these calls to the server's connector; until it does, calling an HTTP action on a hosted deployment returns a clear error. Local servers run it fully.

Tests: `src/hands_tests.rs` (`a_named_http_action_calls_the_api_and_keeps_the_secret_off_every_response`) proves the secret never appears in any page or API response, a guest cannot call an owner-only API action, the reason is required, and a redirect to another host is refused; `src/builder/asks.rs` proves the API ask card appears until a connection exists.
