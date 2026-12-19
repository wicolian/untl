# Security and analytics

This page covers the security model, data and limits of Untl, and what analytics the product and this site send.

## Keep the server private

A local server listens on a loopback address. Do not expose the listener directly. Registration has no email verification, password recovery, organization membership or public abuse controls. `UNTL_TAILNET_LOGIN` can restrict access to an identity from a trusted Tailscale Serve proxy. On a self-hosted image that listens beyond loopback, the server refuses to start with `UNTL_TAILNET_LOGIN`, because any client could send that header.

## Models and credentials

- **Model keys** keeps a person's provider key in memory in the open tab until it is forgotten, they sign out, or the page reloads. Generation passes it through the server to the chosen provider. Use only a trusted installation over HTTPS.
- For host-managed Nexus Auto, set `UNTL_FIREWORKS_KEY` in the service environment from a secret store.
- Generation sends the prompt, schema, descriptions, counts and eligible relationships to the model. Data rows are not sent. Prompts, descriptions and app code can themselves hold sensitive data, so keep secrets out of all three.

## App runtime

- A sandboxed browser frame renders the app's HTML, CSS and client JavaScript. It receives the selected snapshot through a message channel.
- In **Anyone with the link** mode, all viewers see the same selected fields and shared state until a row rule is set. With a row rule, a signed-in person sees only rows that match the rule, checked on the server for every read and write; a link visitor sees no rows. Use non-sensitive records for open links.
- **Named actions.** Every write goes through a declared action with a role check, an optional confirm and reason, and a check that it changes only its declared tables. A refused write is undone. Every call is logged with the caller and the changes before and after.
- **Publish check.** Publishing to outside people is blocked while the row rule would show every row of a sensitive shared object, unless the owner confirms.
- **Imported apps.** Import inlines local scripts and styles, leaves out external scripts and outside requests (listed as warnings), refuses path traversal and links in archives, and never imports server code. The only server code an imported app runs is a named Untl action. Archive and file caps are listed in [Import and the manifest](/docs/import/).
- **CRM tokens.** HubSpot and Salesforce tokens are sealed like other connection secrets and never returned by any route, the spec export included. Untl calls only `api.hubapi.com` and the Salesforce My Domain host, over HTTPS, without following redirects.
- **Recall.** The index reads only approved fields from Fireflies and Slack lists. Credential-shaped fields are skipped. Search is read only and scoped to one workspace.
- A server action runs in a fresh QuickJS worker with no host APIs. The runtime accepts 32 KB of server code, and the server limits the combined launch payload to 345 KB.
- Close or expiry stops further access, but cannot recall copies already seen or exported.
- **Self-host.** The same server runs from one image on your own cloud with Docker Compose or Helm. The code is open source, with a commercial self-host licence for production use. The repository includes an evaluation licence valid until 18 Jan 2027.
- **Not built yet:** one-click OAuth for data sources, SSO, identity matching across sources, action-level write-back to source systems, agents calling actions through MCP, pre-authenticated embed for signed-in outside users, and a wider catalogue of 25 connectors.

## Connections to your own systems

Connections let an app read and write your own Postgres database, internal HTTP APIs and Jira. App pages, guests and records never receive a connection string, header secret or API token.

- Secrets are encrypted at rest with AES-256-GCM. The key comes from `UNTL_CONNECTORS_KEY` when it is set. Otherwise a local or self-hosted server makes a `connectors.key` file next to the database, readable only by its owner.
- Postgres reads run in a read-only transaction with a 5 second statement timeout, one SELECT statement, at most 200 rows and 1 MB of answer, and only `$1`-style parameters.
- Writes always wait for the owner's confirm, which shows the exact SQL or request and values first. The server refuses the confirm if the record changed since.
- Hosts are resolved and checked before any connection. Private, link-local, shared and reserved addresses are refused unless the owner marks an HTTP API internal, or, for Postgres and Jira, the server is local or self-hosted. Cloud metadata addresses are always refused.
- HTTP API calls reach only the endpoints the owner declared. Responses are capped at 1 MB and 10 seconds, with no redirects. Jira calls are capped at 2 MB and 15 seconds.
- At most 3 connector calls run at once for one workspace owner.

## Results and deletion

In **Apps → Archive settings**, choose manual deletion or 1, 7, 30 or 90 days after an app closes. Manual deletion is the default. Before deletion, choose **Export archive** on the closed app. To remove a closed archive early, choose **Delete archive**, type **DELETE** and confirm.

Deletion removes the app, its local snapshot, saved results, review details, app-specific receipts, queued deliveries and runtime recovery state. Independent datasets, skills, downloaded files and external copies have their own lifetimes.

## Limits

- **Data:** local state 256 KB; cloud state 64 KB. Preview up to 500 rows and 40 fields; up to 8 datasets per app.
- **Live records:** 2,000 records per app, 4 KB of fields per record (40 fields, depth 3), 3 MB per app, 25 records per page. Record writes 300 per 10 s and step calls 30 per 10 s per app.
- **Hosted guest runtime:** every guest action is a fresh QuickJS worker with a 300 ms execution deadline, and each grant allows 30 action attempts per 10 s window. The guest HTTP API throttles at 50 requests per second with a burst of 200.
- **Hosted sign-in:** demo workspace creation is capped at 500 per UTC day. Sign-in and demo starts are capped at 30 per 10 minutes per source address.

## Product analytics

The hosted Studio at app.untl.fyi and demo.untl.fyi sends anonymous product analytics to PostHog: page addresses with ids and link tokens removed, and a few named steps (demo started, app generated with its duration and model, app published, list linked, access granted, domain attached). It never sends prompt text, app content, record values, emails or names, and it identifies nobody. Session replay and autocapture are off.

Analytics is off unless the build sets `VITE_POSTHOG_KEY`, so self-hosted and local builds send nothing. See `web/src/analytics.ts`.

## Site analytics

This site (the landing page and these docs) uses the same rules. The code is in `site/lib/analytics.ts`.

- **Off unless set.** Analytics runs only when the site is built with `NEXT_PUBLIC_POSTHOG_KEY`. The host comes from `NEXT_PUBLIC_POSTHOG_HOST`, default `https://us.i.posthog.com`. A build without the key loads no analytics script and sends nothing.
- **Two events only.** `docs_viewed`, with the path of the docs page. `cta_clicked`, with which link was clicked, such as `try_demo`, `read_docs` or `github`.
- **Nothing kept on the device.** PostHog state stays in memory, so no cookie or local storage entry is written for analytics.
- **Nobody identified.** No identify call, `person_profiles: "identified_only"`, no autocapture, no page leave events, no session recording, no surveys, no feature flag call and no remote config scripts.
- **Path only.** Before an event leaves the browser, every address property is cut to its path. Host names, query strings and hashes are removed. The referrer is not saved.

```ts
posthog.init(key, {
  api_host: host,
  person_profiles: "identified_only",
  autocapture: false,
  capture_pageview: false,
  capture_pageleave: false,
  disable_session_recording: true,
  disable_surveys: true,
  disable_external_dependency_loading: true,
  advanced_disable_flags: true,
  save_referrer: false,
  persistence: "memory",
  before_send: scrubToPath,
});
```

The theme switch keeps your light or dark choice in local storage on this device. It is not sent anywhere.

