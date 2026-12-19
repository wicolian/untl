# Bring your own data (prospects connect their own source)

An app on its own subdomain can let signed-in outside people connect their own data, so a prospect tries the
app on their numbers instead of the vendor's sample rows. It is off by default and the app owner turns it on
per app.

## What the app owner sets

On the app, set the row rule first: **Each person sees rows where `<field>` matches their email**. Then allow
prospect data for one table of the app and pick which sources are allowed:

- CSV upload
- Google Sheet link (shared with anyone who has the link)
- Read-only Postgres connection string
- Read-only MySQL connection string (connection strings are accepted and stored encrypted; live MySQL reads
  are not available on this server yet)
- HubSpot private app token (read scopes for the CRM objects)

The table must keep its own rows (not a shared map object) and must have the rule's text field. While prospect
data is allowed, the rule cannot be changed to another kind or field, so one prospect can never see another's
rows.

API: `GET /api/apps/{id}/guest-data` reads the setting; `POST /api/apps/{id}/guest-data` with
`{"enabled": true, "table": "accounts", "sources": ["csv", "hubspot"]}` saves it. `{"enabled": false}` turns
it off.

## What a signed-in end user sees

On the app's own address, after signing in with an email code, a "Connect your data" block appears only when
the owner allows it. The person picks an allowed source, connects, and sees each connection with its row count
and last update, with Refresh (all sources except CSV) and Disconnect.

Their rows land in the app's table with the row rule field stamped with their own email. Only that person and
the app owner (including View-as) see them. Reconnecting or refreshing replaces only that person's rows from
that source; disconnecting removes them.

API on the connected host: `GET /api/site/connect`, `POST /api/site/connect`,
`POST /api/site/connect/{id}/refresh`, `POST /api/site/connect/{id}/disconnect`.

## Credentials and limits

- A credential (connection string, HubSpot token, Sheet link) is encrypted at rest with the connection key
  (`UNTL_CONNECTORS_KEY`), used only for that person's refresh, and never returned to a page or the app.
- It is deleted when the person disconnects or the app ends (deadline reached or closed).
- Outside people's connections may reach only public addresses: loopback, private, link-local and cloud
  metadata addresses are refused, even on a self-hosted server where owner connections may allow internal
  addresses. Redirects are refused and HTTP is HTTPS only for Sheet and HubSpot calls.
- Limits: up to 2,000 rows per connection, 40 CSV columns, 1 MB per CSV upload or Sheet download, 8 KB per
  row, the app's existing 2,000 row and 3 MB caps, read-only transactions with a 5 second statement timeout
  and a 1 MB answer cap for Postgres, and at most 8 connections per person.

## Usage feed

Each connect, refresh and disconnect writes an event the owner's usage feed shows, for example
"Acme connected 1,204 rows from HubSpot". Read it at `GET /api/apps/{id}/data-events` (owner only); the deal-loop usage feed is `GET /api/apps/{id}/usage`.

## Not covered

- Hosted apps on the cloud runtime keep their own site and table runtime, so this setting and the end-user
  block apply to apps served by this server (own-server sign-in) until the hosted runtime gets the same
  routes.
- MySQL connection strings are validated, encrypted and cleaned up, but live MySQL reads return a plain
  message that they are not supported yet.
