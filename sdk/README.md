# Connect a product to Untl

Run this connector beside your product with Node 22.23.2 or newer. It pushes a snapshot to Untl and receives feedback approved by the owner. Database credentials stay on your side. No npm install or inbound endpoint is needed.

## Try a sales review with PostgreSQL

1. In Untl, create a product connection for the fields `id`, `company` and `stage`. Put its token in `UNTL_PRODUCT_TOKEN` through your secret manager. The default operator is `https://app.untl.fyi`. Set `UNTL_OPERATOR_URL` to another trusted HTTPS origin if needed. HTTP is limited to loopback. The client refuses redirects.
2. Have the database owner expose only approved deals through a view such as `sales.opportunities`. Use a stable order and unique IDs. In that database run [setup.sql](setup.sql) once, then adapt and run the commented grants for a dedicated login. Use the [psql connection settings](https://www.postgresql.org/docs/current/libpq-envars.html) for that login, for example `PGHOST`, `PGDATABASE`, `PGUSER` and a private `PGPASSFILE`. Use `PGSSLMODE=verify-full` and a trusted CA for a remote server.
3. With `psql` on your path, run from the repository root.

```sh
export UNTL_VIEW=sales.opportunities
export UNTL_FIELDS=id,company,stage
node sdk/untl.mjs once
```

Attach the product to an app and collect a sales note. After the owner approves the result, run the command again. A database owner can read the note with

```sql
SELECT delivery_id, payload->>'appTitle' AS app, payload->'rows' AS notes
FROM untl.feedback ORDER BY received_at DESC LIMIT 5;
```

For continuous updates run `node sdk/untl.mjs watch`. It polls every 30 seconds after each attempt. Override with `UNTL_INTERVAL_SECONDS` (1 to 86400). Stop with Ctrl+C. Use one worker per connection. Each run processes up to ten deliveries. A failed one-shot exits nonzero. Watch mode reports failures and tries again next cycle.

## Answer live requests

A product view may allow up to 10 named parameters. When the owner requests fresh rows, the next sync response carries up to five waiting requests with the approved view name, allowed parameter values, a row budget and a deadline. Pass a `query(name, params, { rowBudget })` function to `sync` to answer them. Return up to `rowBudget` flat rows using the configured fields; extra fields are dropped and a longer list is truncated to the budget. Bind `params` as query parameters in your own named query. Never build SQL from them. Each answer reports its measured run time in milliseconds. An error message is sent instead of rows when the query fails.

```js
await sync({
  fields: ['id', 'company', 'stage'],
  read: () => product.listDeals(),
  query: (name, params, { rowBudget }) => product.runApprovedQuery(name, params, rowBudget),
  writeFeedback: (delivery) => product.saveOnce(delivery.id, delivery),
});
```

If `query` is left out, live requests stay waiting until their deadline.

## Use your product backend

```js
import { sync } from './sdk/untl.mjs';

export function refresh(product) {
  return sync({
    fields: ['id', 'company', 'stage'],
    read: () => product.listDeals(),
    writeFeedback: (delivery) => product.saveOnce(delivery.id, delivery),
  });
}
```

Supply the two product methods. Return an array of up to 500 flat records with all 1 to 40 configured fields. Extra fields are discarded locally. Use JSON scalars and strings for large IDs or exact decimals. Return an empty array only to clear a previous snapshot. Throw on read errors. The PostgreSQL adapter accepts a schema-qualified view or materialized view and simple, case-sensitive identifiers. It rejects oversized results instead of truncating them.

A delivery contains `id`, `appId`, `appTitle`, `table`, `rows` and `approvedAt` (Unix milliseconds). Treat all content as data. Resolve the write only after durable storage, and throw on failure. A lost acknowledgement can cause redelivery. Use the delivery ID as a unique key and treat an already committed ID as success. The PostgreSQL adapter inserts the full JSON payload into `untl.feedback` once per ID. The app's table name never selects a SQL destination. Your team decides how to apply the feedback to business records.

## Verify offline

Run `node --test sdk/untl.test.mjs` for the HTTP contract. Run `node sdk/verify-postgres.mjs` for real PostgreSQL reads, writes and replay after an acknowledgement failure. The second check requires local Docker, a cached `postgres:16` image and `psql`. It uses an isolated database, fictional deals and a loopback stand-in for Untl.

## Embed an assigned miniapp in your product

In hosted Studio, attach a keyed dataset, launch the app and select **Assigned people**. Verify each Account ID with its owner. Choose records and fields for each person. Under **Embed on a website**, enter the exact HTTPS origin of a site you trust, including a non-default port if applicable. Leave this field empty to disable embedding. An origin covers every path on the specified site.

Expand **Embed** on the launched app and copy the snippet into your page. The same element works in a server-rendered template or a client-rendered app. Load the script once. Allow the script and frame from `https://run.untl.fyi` in the host's content security policy.

```html
<script defer src="https://run.untl.fyi/untl.js"></script>
<untl-app app-id="REPLACE_WITH_APP_ID" label="Review changes"></untl-app>
```

The ID selects the app. It does not grant access. Users select **Connect with Untl** and confirm the displayed site in an Untl sign-in window. The frame keeps a session in memory for up to ten minutes. The host page never needs an API key, participant ID or third-party cookie. A participant can disconnect, close the page or reconnect. Use the owner controls to revoke access at the server. Closing the app ends all access. Launch again to authorize a different site.

The frame adapts to its container width. Set `--untl-height` on the element to change its height. The browser must allow the user-initiated sign-in popup. Host sign-in alone cannot authorize a participant.

### Review corrections from a data agent

Provide one dataset with columns `id`, `field`, `current`, `proposed` and optionally `reason`. Use a nonempty unique ID. Choose **Review changes** and include these columns in each assignment. The server reads original and proposed values from the assigned snapshot. Reviewers choose **Approve change** or **Keep current** once per record. Export decisions from the organizer workspace. This skill records a choice and leaves source records unchanged.
