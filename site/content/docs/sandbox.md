# Why every Untl app runs in a sandbox

A sales engineer asks an agent for a proof of concept on a prospect's data. The agent writes an app: a page, some server functions, a few tables. Nobody read the code before it ran. Untl treats it as code you did not write and cannot fully trust. So it runs in a box.

## Cannot get out

The build sandbox turns the agent's files into one HTML page. Each build call runs in its own Lambda invocation (a Firecracker microVM) on our cloud, or in a temporary folder on a developer machine. The model never gets a shell. No package is installed at build time. Nothing needs the network. A request may write only under `src/`, with fixed file types and size limits, and the build reads only `src/` and the installed packages. The sandbox role can write logs and nothing else, and only the hosted Studio role may invoke it.

<!-- infra/sandbox/main.tf, docs/sandbox.md, sandbox/run.mjs -->

The app's server functions run per call in QuickJS. Every call gets a fresh runtime with a 16 MiB heap, a 320 KiB stack, a 500 ms deadline and a 64 KB output cap. The code sees one small `db` object and the frozen caller context. It sees no host APIs, no filesystem and no network.

<!-- runtime/fnvm.js, src/tables.rs -->

The app page itself runs in a sandboxed browser frame. It allows inline scripts and forms only. No network, no `eval`, no external URL.

<!-- web/src/Frame.tsx, docs/sandbox.md -->

## Cannot take over

A run has walls on every side. An app holds at most 2,000 rows and 3 MB in its own tables. Server functions are limited to 120 calls and table reads to 300 per 10 seconds. Inputs and outputs have byte caps. The model call has a step limit, a time limit and an AI step allowance per app (200 by default).

<!-- src/tables.rs (MAX_ROWS, MAX_APP_BYTES, FUNCTION_RATE, TABLE_RATE, MAX_INPUT_BYTES), src/steps.rs (DEFAULT_AI_LIMIT), src/builder/agent.rs -->

If the model provider is slow or down, Untl retries once, then moves to a backup model and says so in the receipt. A spend or budget refusal never falls back. A limit someone set on purpose stays set.

<!-- docs/resilience.md, src/chain.rs, src/engine.rs, operator/billing.js (spend ceiling) -->

## A pass, not a master key

The app never holds a database password or a connector secret. Each read and write goes through the server, which resolves who is calling and applies the app's one row rule at that moment. The rule is checked on the server for every read and write, per person. With no rule, an outside person sees no rows. The rule is applied again inside the runtime.

<!-- src/rows.rs, runtime/tables.js, docs/row-scoping.md -->

Every write goes through a named action. Each action names the tables it may change and the roles that may run it, and can require a confirm and a reason. The caller is resolved on the server and passed to the function read-only. Every call appends one audit entry with who, why, and the changes before and after. A write to an undeclared table is refused and undone.

<!-- src/actions.rs, site/content/docs/actions-and-rows.md -->

Connector secrets are encrypted at rest with AES-256-GCM and never returned by any route or sent to a page. On hosted apps, the guest-pull function that reads a prospect's own source runs one task only and refuses everything else. Its role can read the connectors key and write its own logs, nothing more.

<!-- src/connectors.rs (seal, open), infra/guestpull.tf, operator/index.js, docs/bring-your-data.md -->

## No way out for a trick

Text can carry instructions. A row, a document or a prompt can tell an agent to send data somewhere. The app code that follows can still only reach what Untl allows. Outbound calls resolve the host, check the address, pin it and connect to that address. Private, link-local, shared and reserved addresses are refused. Cloud metadata addresses are refused always. Redirects are not followed.

<!-- src/connectors.rs (checked_addr, ip_blocked, redirect::Policy::none) -->

Outside people's connections are held to the same rule with no internal exception. They may reach public addresses only, over HTTPS where required, with no redirects.

<!-- docs/bring-your-data.md, src/connectors.rs -->

## Wiped after use

An app ends on a date or when its deal reaches Closed Won or Closed Lost. Whichever comes first closes it. A closed app stops taking calls. Prospect credentials and connections are deleted at close. The connected rows stay with the app's results, and the result goes back to the CRM and the business map. The map keeps the result, not the access.

<!-- docs/deal-loop.md, docs/bring-your-data.md, docs/security.md -->

The build sandbox keeps nothing between calls. Each invocation is a fresh microVM or temporary folder.

<!-- docs/sandbox.md, infra/sandbox/main.tf -->

## Nothing outlives its permission

Apps read through the business map, never copy it. There are no per-app data copies. Every read goes through the map and its rules at that moment, so a change to a person's access or a list's fields applies on the next read. There is no cache that remembers yesterday's permission.

<!-- site/content/docs/concepts.md, src/identity.rs (read_through), src/rows.rs -->

## Defence in depth, and your own box

No single lock carries the whole weight. The box limits what code can do. The row rule limits whose data it sees. Named actions limit what it can change. The audit log records what happened. If one fails, the others still hold.

Teams that want their own machine run Untl in their own cloud: one image, Docker Compose or Helm, with workspaces, apps, results and generated code on their servers. For several servers, Postgres holds the database and the servers run as replicas. The sandbox runs as its own role that only the server can reach.

<!-- docs/self-host.md, deploy/helm/untl, deploy/docker/compose.ha.yaml -->

**What this means for you:** an agent can build and run a useful app on your data, and the worst case stays inside a box that ends with the job.
