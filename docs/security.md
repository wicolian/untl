# Security, data and limits

These sections moved from the README unchanged.

## Choose how long to keep results

In **Apps → Archive settings**, choose manual deletion or 1, 7, 30 or 90 days after an app closes. Manual deletion is the default. The workspace setting applies to future Studio and Slack miniapps. A launch captures the current setting. Changing it later leaves existing apps alone. The demo workspace still expires after 24 hours.

Closing an app ends guest access. The archive period starts when it closes, even if you stop it early. A day means 24 hours. The Apps list shows any scheduled deletion. The cleanup worker can run later during an outage or a backlog. Before deletion, open the closed app and choose **Export archive**. The private JSON includes source, results and available scope and review information. It can include assigned account IDs and sensitive literals. Keep this file private. The ordinary **Export state** option downloads only the saved state.

To remove a closed archive early, choose **Delete archive**, type **DELETE** and confirm. Deletion removes the app, its local snapshot, saved results, review details, app-specific receipts, queued deliveries and runtime recovery state. It leaves minimal metadata to recognize repeated cleanup requests. A delivery already in flight may still finish.

Independent datasets, copies saved as skills, separate workflow and stand-in records, downloaded files, messages, external integrations and backups have their own lifetimes. Deleting an archive cannot recall those copies. Disconnect an assigned domain and remove its DNS record separately.

## Models and credentials

**Model keys** lets an operator supply an OpenAI, Anthropic, Gemini, OpenRouter, Vercel AI Gateway or Fireworks API key and model ID for custom app generation. Untl keeps that key in memory in the open tab until forgotten, signed out or reloaded. Generation passes it through the private server to the selected provider. Use only a trusted installation over HTTPS. Provider billing applies. A local key overrides Nexus for custom apps, so choose Nexus Auto for a Nexus demonstration.

For host-managed Nexus Auto set UNTL_FIREWORKS_KEY in the service environment using a secret store. The server shares a default allowance of 20 generation attempts per process. Set UNTL_PLAN_LIMIT to change it. A restart resets the counter. This is not a dollar limit. Leave the key unset to use skills, custom HTML, local guided templates or BYOK.

Generation sends the prompt, schema, descriptions, counts and eligible relationships to the chosen model. Data rows are excluded. Revision sends the current document, and optional repair uses a bounded set of exact substitutions. Prompts, descriptions and app code can themselves contain sensitive data. Keep secrets out of all three.

## App runtime and boundaries

The operator stays private. [Configure the AWS runtime](../infra/README.md) for public guest links and server actions. [Connect Slack](../slack/README.md) to request a plan in a thread and approve a launch there. Try `@Untl create seat booking for 20 minutes` or `/untl use skill "Stock check" for 2 hours`. The built-in booking example and named skills bypass inference. Other Slack requests use the operator’s Nexus Auto allowance.

A sandboxed browser frame renders the HTML, CSS and client JavaScript. It receives the selected snapshot through a message channel. In **Anyone with the link** mode all viewers see the same selected fields and shared state. With AWS enabled, anyone with the link can participate over the internet. Use non-sensitive records. Use guided review for per-person grants. Close or expiry stops further access but cannot recall copies. The operator retains source and results. Save eligible result tables as new sources or export the state.

- Read `untl.data`, `untl.links` and `untl.state`. For client-only apps use `await untl.save(next)` to replace state. Local state is limited to 256 KB. Cloud state is limited to 64 KB and must fit with the deployed snapshot. Resolve conflicting edits by reloading.
- With a server action call `await untl.run(input)`. A fresh QuickJS worker runs `function handle(input, state, data, links)` and expects `{state, output}`. Only the function can update state. The browser receives the output and updated state. Keep the function synchronous, validate inputs and never include credentials. The worker has no host APIs. Launch checks syntax and the entry point. It cannot guarantee correct logic. Test your app before sharing.
- Actions are disabled in draft preview. The runtime accepts 32 KB of server code and the operator limits the combined payload to 345 KB. Each action runs on demand, with no persistent container. See [execution limits](../runtime/README.md).
- Saved skills carry a title, HTML and optional server code. They do not bundle the attached datasets, access grant or saved state. Review literal text in code before sharing.

UNTL_ADDR can override the loopback listener. UNTL_DB sets the private SQLite file, default .untl/state.sqlite3. UNTL_TAILNET_LOGIN optionally restricts access to an identity supplied by a trusted Tailscale Serve proxy. Do not expose the listener directly. Registration lacks email verification, password recovery, organization membership and public abuse controls. Keep it private.

## Connections to your own systems

Connections let an app read and write the company's own Postgres database, internal HTTP APIs and Jira (Cloud, API token). The owner sets each one up in Connections; app pages, guests and records never receive a connection string, header secret or API token.

- Secrets are encrypted at rest with AES-256-GCM. The key comes from UNTL_CONNECTORS_KEY (64 hex characters) when set, otherwise from a `connectors.key` file next to the database, created readable only by its owner. Keep both private and back them up with the database: without the key, saved connections cannot be decrypted.
- Postgres reads run inside a read-only transaction with a 5 second statement timeout, one SELECT statement, at most 200 rows, and only `$1`-style parameters. Writes (INSERT, UPDATE, DELETE; UPDATE and DELETE need WHERE) run only through an owner-confirmed action that shows the exact SQL and values first. Apps see table and column names, never rows, in the builder prompt.
- HTTP API calls reach only the endpoints the owner declared, with a fixed header secret. Addresses on localhost, private, link-local, shared and reserved ranges are refused unless the owner marks the connection internal; the cloud metadata addresses 169.254.169.254, 169.254.170.2 and fd00:ec2::254 are always refused. Responses are capped at 1 MB and 10 seconds, with no redirects.
- Jira uses the site's REST API v3 with the owner's email and API token, capped at 2 MB and 15 seconds.
- On a hosted deployment the operator Lambda must be able to reach the customer's database or API network. No hosted egress change ships with this; hosted apps' read steps do not receive connector secrets, so connector read tools run only on a self-hosted or local server.

## Limits and cost

Hosted Studio and the guest runtime share one AWS account per stack. Current limits:

- Nexus Auto allowance: 5 generations per demo workspace, 20 calls per signed-up account per UTC day, 300 calls per UTC day across all hosted workspaces, and 5 concurrent Nexus builds per workspace. The per-workspace concurrency cap keeps one busy workspace from holding the studio's concurrent executions, so other workspaces keep building while it is saturated. A normal session runs one build at a time, and a demo workspace has only 5 generations in total, so the cap adds no new refusal there. Only a workspace that starts a sixth Nexus call while five are still running is refused, with "This workspace already has 5 builds running. Wait for one to finish, then try again." Its prompt stays in the editor and nothing is counted.
- Studio (operator) Lambda: 20 reserved concurrent executions, 125 s timeout. Guest runtime Lambda: 100 reserved concurrent executions, 10 s timeout. The guest HTTP API throttles at 50 requests per second with a burst of 200. Every guest action is a fresh QuickJS worker with a 300 ms execution deadline and a 3.5 s outer worker timeout, and each grant allows 30 action attempts per 10 s window. See [runtime limits](../runtime/README.md).
- Build sandbox Lambda: 10 reserved concurrent executions, 60 s timeout, 3008 MB, logs only; only the Studio role may invoke it. A request holds at most 200 files and 2 MB under `src/`. A launched page may be up to 300 KB and still shares the 345 KB launch budget with its action and data. See [Build sandbox](sandbox.md).
- Live records and AI steps: 2,000 records per app, 4 KB per record fields (40 fields, depth 3), 3 MB per app, 25 records per page; record writes 300 per 10 s and step calls 30 per 10 s per app. AI steps 50, 200 or 1,000 per app (default 200, hosted demo at most 60), and 100 per demo workspace, 400 per account, 1,500 per site per UTC day, separate from the builder allowance. Steps and the AI limit are fixed at launch; guests send only a step name and record id, and the prompt, model call and output validation stay on the server.
- Demo workspace creation is capped at 500 per UTC day; sign-in and demo starts are capped at 30 per 10 minutes per source address. A workspace holds at most nine 340 KB compressed chunks (32 MB before compression). Each guest action attempt is counted in a fixed 10 s window per grant.
- Cost bounds: model spend is bounded by the 300-call daily ceiling. At the measured median of about $0.007 per generated app, 300 calls a day is about $2.10. Guest runtime cost is bounded by the per-grant action limits, the 10 s Lambda timeout and the 50 requests per second gateway rate. DynamoDB is on-demand with table caps of 1000 read and 2000 write request units for the studio table and 500 read and 1000 write request units for the runtime table, and each request reads or writes a bounded number of items.
- Scaling policy: raise the studio or runtime reserved concurrency only after measuring the daily counter, per-workspace cap and queue behavior at the current values, and keep the per-workspace cap a small fraction of the studio reservations. No production reservation change was made for this.
- A job that needs to outlive one request (long polling, streaming, cron sweeps, multi-step agents) does not belong in these Lambdas. The retirement queue already uses EventBridge with a one-minute worker and the Slack relay runs as its own long-lived service. Give any new job of that shape its own small service instead of a longer Lambda timeout.
