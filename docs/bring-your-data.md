# Bring your own data (prospects connect their own source)

An app on its own subdomain can let signed-in outside people connect their own data, so a prospect tries the
app on their numbers instead of the vendor's sample rows. It is off by default and the app owner turns it on
per app.

## What the app owner sets

On the app, set the row rule first: **Each person sees rows where `<field>` matches their email**. Then allow
prospect data for one table of the app and pick which sources are allowed:

- CSV upload
- JSON link (a public HTTPS URL returning an array of flat records, without redirects or extra headers)
- Google Sheet link (shared with anyone who has the link)
- Read-only Postgres connection string
- Read-only MySQL connection string (`mysql://user:password@host:3306/database`; TLS is always required)
- HubSpot private app token (read scopes for the CRM objects)

The table must keep its own rows (not a shared map object) and must have the rule's text field. While prospect
data is allowed, the rule cannot be changed to another kind or field, so one prospect can never see another's
rows.

In the Studio: Share, then the app's own address panel, then **Prospects may connect their own data**. Choose
the table the rows go to and the sources people may use, then save.

API: `GET /api/apps/{id}/guest-data` reads the setting; `POST /api/apps/{id}/guest-data` with
`{"enabled": true, "table": "accounts", "sources": ["csv", "hubspot"]}` saves it. `{"enabled": false}` turns
it off. To allow JSON, include `json` in `sources`. A signed-in person connects with
`{"source":"json","url":"https://example.org/accounts.json"}`. A response such as
`[{"name":"Acme","seats":12}]` supplies the fields. The signed-in email overrides any value in the rule field.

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

- A credential (connection string, HubSpot token, Sheet or JSON link) is encrypted at rest with the connection key
  (`UNTL_CONNECTORS_KEY`), used only for that person's refresh, and never returned to a page or the app.
- It is deleted when the person disconnects or the app ends (deadline reached or closed).
- Outside people's connections may reach only public addresses: loopback, private, link-local and cloud
  metadata addresses are refused, even on a self-hosted server where owner connections may allow internal
  addresses. Sheet, JSON and HubSpot calls require HTTPS and refuse redirects. JSON links use port 443.
- Limits: up to 2,000 rows per connection, 40 CSV or JSON fields, 1 MB per CSV upload, Sheet or JSON download, 8 KB per
  row, the app's existing 2,000 row and 3 MB caps, read-only transactions with a 5 second statement timeout
  and a 1 MB answer cap for Postgres and MySQL, and at most 8 connections per person.
- MySQL uses the official `mysql_async` driver with rustls. The session is set read only before any read
  (`SET SESSION TRANSACTION READ ONLY`, then `START TRANSACTION READ ONLY`), with `MAX_EXECUTION_TIME` of
  5 seconds. Only tables of the connection's own database can be read. The checked address is pinned for the
  connection while TLS still verifies the host name.

## Usage feed

Each connect, refresh and disconnect writes an event the owner's usage feed shows, for example
"Acme connected 1,204 rows from HubSpot". Read it at `GET /api/apps/{id}/data-events` (owner only); the deal-loop usage feed is `GET /api/apps/{id}/usage`.

## On the hosted cloud

Apps on the hosted runtime (own domain with sign-in) get the same block and routes:

- Saving the setting in the Studio sends it to the runtime, which keeps it on the app.
- The runtime checks the signed-in person, the setting and the row rule, then asks the Studio function to
  fetch. The fetch runs there with the connection key in its environment and the same address refusals, so a
  credential is never in the runtime's clear and no private or metadata address is reached.
- The sealed credential is bound to the app, the person and the source, and stored in the app's DynamoDB items
  with an expiry at the app's end. Rows are written through the hosted row path with the rule field set to the
  person's email.
- Closing the app deletes every connection and its credential. The connected rows stay with the app's results,
  like every closed app's rows, and go when the app is purged.
- On a plain share link there is no verified person to own the rows, so nobody can connect there. While the
  setting is on, the row rule is by email and the app's own address is live, the share link shows a short note
  with that address so the person can sign in there. Otherwise nothing is shown. This holds on this server too.
- Verifying a new address updates the sign-in link automatically. Moving the deadline updates the expiry
  on existing connections. The app still checks the current address and row rule on every connection.

Infra the hosted path needs (not applied by this change): the runtime role needs `lambda:InvokeFunction` on the
Studio function, and the runtime needs `UNTL_STUDIO_FUNCTION` set to that function's name.

## Not covered

- When the owner turns the setting off, existing connections stay until the person disconnects or the app
  ends.
