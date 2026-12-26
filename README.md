# Untl

> 🏆 **2nd place, Startup track (open + closed weights)** at the Fireworks Ultra-fast Buildathon, December 2026. [See the winner page](https://ultra-fast-buildathon.fireworks.ai/winners?project=25277bc4-acae-4d8b-8456-bdeacf8411f4).

**Your business map is permanent. The apps on it are temporary.**

Send a prospect a live app on your real product data instead of a mockup. You can still change it after you send it, you see who opened it and what they did, and each person sees only their rows. When the deal ends, the app ends, the result is written back to the map, and the feature goes to engineering as a spec or into your own product as an embed.

First use: a sales team runs proofs of concept on prospect data, live before lunch ends. Also used for event portals, pilot approvals, partner consoles and one-off internal tools.

Untl is the governed runtime for disposable software on company data. Sales engineers ship a working POC of a missing feature by the next call, on the prospect's own subdomain, seeing only their rows, open until the deal closes. Any app, from Untl's template-first builder or imported from another AI builder, gets the same three layers: the Business map, scoped actions, and a runtime with end-user sign-in, per-user rows and an end condition.

[Website: untl.fyi](https://untl.fyi/) | [Live demo](https://demo.untl.fyi/) | [Studio](https://app.untl.fyi/) | [Pricing](https://untl.fyi/pricing) | [How Untl uses Fireworks Nexus](docs/nexus.md) | [Evaluation](docs/eval/README.md) | [Developer docs](site/content/docs) | [API reference](site/content/docs/api-reference.md) | [The deal loop](site/content/docs/deal-loop.md) | [Actions and row scoping](site/content/docs/actions-and-rows.md) | [Import and the manifest](site/content/docs/import.md) | [Security and limits](site/content/docs/security.md) | [Self-host](docs/self-host.md) | [Run locally](docs/run-locally.md) | [Agents](docs/agents.md) | [Unit economics](docs/unit-economics.md)

Built for the [Fireworks Ultra-fast Buildathon](https://ultra-fast-buildathon.fireworks.ai/) (Startup track) on **Fireworks Nexus Auto**: the coding agents that built most of Untl and the builder inside Untl both run on Nexus. See [Built on Fireworks Nexus](#built-on-fireworks-nexus).

![Untl Studio: the app ledger with an Until line for every app](site/public/shots/ledger-light.png)

## The three layers

Every app on Untl runs on the same three layers. The builder is only one way in.

| Layer | What it does | Why a builder cannot skip it |
| --- | --- | --- |
| Business map | Connected sources become shared objects (Account, Deal, Ticket) that apps read through, never copy | Apps that copy data create silos and stale numbers. Delete an app and its data stays on the map |
| Scoped actions | Every write is a named action with a role check, an optional confirm, a required reason and a log entry | Generated code has no raw write path. A write to an undeclared table is refused and undone |
| Runtime | Hosted sandbox, end-user sign-in, per-user row scoping checked on the server, embed or own subdomain, end condition | A generated page alone has no sign-in, tenancy or retirement |

The signature is the **Until line**: a thin timeline from created to now to the end condition, shown in the app ledger, the studio header, the Access sheet and the end-user footer. Beside every preview, the **Contract** panel says in plain words what the app may read, which actions it may take, who may sign in and when it ends.

## Who it is for

**Sales engineers at B2B data and dev-tool companies of 20 to 500 people.** Every active deal needs a working proof of a missing feature by the next call. Untl runs that POC on the vendor's connected product data, with the prospect signed in on the vendor's subdomain, and ends it when the deal closes.

The same runtime covers partner and event portals, ops consoles with confirmed writes, customer mini apps and stand-ins (see [Other uses](#other-uses)).

## Any builder in

**Untl's template-first builder.** Open a proven starter with no model call, then change it in plain words. Nexus Auto edits the template instead of writing from nothing, and every call has a receipt (model, replies, tokens, wall time). Starters include the three POC starters (custom dashboard, approval flow, integration preview), Sales POC, Admin console, Hackathon portal, Buildathon portal and Auroral Basin: voxel world; 26 templates in all, and the demo apps open as prebuilt React projects. A build shows its steps grouped by stage with a live preview as soon as a version passes. Before a React build is saved, Untl mounts it in a disposable sandbox with empty data and presses one button; a crash or an empty page goes back to the builder in the same request. Then Untl looks at the app: it renders it at desktop (1440 px) and phone (390 px) width in headless Chromium, measures overflow, contrast and tap targets, and sends both screenshots to Nexus Auto, which reads images. What it finds goes back to the builder for one repair round. On the hosted service the screenshots come from a separate render Lambda (`vision/`). Draft preview rows stay in your browser across reloads until you publish or reset them. **Brand import** reads colours, fonts, logo and voice from your website or brand guidelines, and you review everything before it is applied. Hold to talk voice input works in the prompt box, and Recall cites your Fireflies calls and Slack messages in the build chat.

**Import from another AI builder.** Paste a single HTML page or artifact, upload a zip export, or point at a public GitHub repository. Untl reads it, proposes bindings to your map objects and shows them for confirmation. Confirmed, it runs with the same sign-in, rows, actions and end time as any other app. External scripts and requests to outside hosts are left out and listed as warnings; server code is not imported; the only server code an imported app runs is a named Untl action.

The contract is the app manifest (`untl.json`):

```json
{
  "version": 1,
  "name": "Deal room",
  "data": [{ "object": "customer", "fields": ["email", "name"], "access": "read" }],
  "actions": [{ "name": "log_call", "label": "Log a call", "ownerOnly": false }],
  "roles": { "signIn": { "mode": "domain", "domain": "acme.test" } },
  "rowRule": { "mode": "match", "field": "email" },
  "until": { "kind": "date", "at": 1798761600000 }
}
```

`GET /api/apps/{id}/manifest` exports the same file for any existing app. See [site/content/docs/import.md](site/content/docs/import.md).

## The deal loop

1. **Connect.** Connect your demo dataset or product database read-only. Connect HubSpot or Salesforce for the deal and its contacts.
2. **Build.** Open a POC starter: custom dashboard, approval flow or integration preview. Shape it on the prospect and a map object, or describe the change in plain words.
3. **Share.** Put it on your subdomain. The prospect signs in with an email code and sees only their rows. View as shows you exactly what they will see before you send it.
4. **Watch.** The usage feed shows who opened it, what they did and when: opens, saves and actions, per person. A weekly digest endpoint returns the same numbers.
5. **Close.** The app ends on its date or when the deal stage turns Closed Won or Closed Lost. Push the result and usage to the deal as a HubSpot note or a completed Salesforce task. Promote to spec exports the manifest, a plain spec, the usage and a working reference build for engineering (`untl_promote_spec` in the MCP server's deal mode).

The deal check runs every 5 minutes on a private server. On the hosted service it also runs when someone opens the app after the stage changes. See [site/content/docs/deal-loop.md](site/content/docs/deal-loop.md).

## Other uses

| Use | What Untl gives you | Status |
| --- | --- | --- |
| Partner and event portals | Hackathon portal starter: teams submit, judges score, the leaderboard ranks live. Entries stay on the map | Available |
| Ops consoles | Admin console starter: each change shows before and after, needs a reason and goes in the audit log. Confirmed writes to Postgres, HTTP APIs, Jira and GitHub exist today | Available. Action-level write-back to source systems is Coming |
| Customer mini apps | Embed an app in your product with one script tag, inline or as a chat button, in your brand | Available. Pre-authenticated embed for signed-in outside users is Coming |
| Stand-ins | Cover a broken or missing tool with a gap, a slot, an end condition and a scorecard. The Gallery includes a Code review stand-in | Available |

## Governance and trust

- **Row scoping.** One rule per app, written as a sentence: each person sees rows where a field matches their email, their email domain, their company from a CRM contact, or a list you assign. The server applies it to every read and write. With no rule, outside people see no rows. Publishing "Everyone sees all rows" for a sensitive shared object is blocked until the owner confirms. View as previews one person's rows.
- **Actions and audit.** Every action names who may run it, which tables it may change, and whether it needs a confirm or a reason. Every call is logged with the caller, the changes before and after, and whether it succeeded. A refused call is undone. Per-record history shows every action that changed one shared record.
- **Sign-in.** Email one-time-code sign-in on your own subdomain: anyone with a code, one email domain, named emails, or contacts on a CRM deal.
- **Share with your team.** Publish to **People in this workspace**: the link opens only for signed-in members, and the app knows who is using it (`window.untl.user`) and who else can open it (`window.untl.people`). **Try it privately first** publishes an owner-only preview link. Public link viewers get neither.
- **Self-host and open core.** One image with Docker Compose or Helm; workspaces, apps and results stay on your servers. The code is public, with a commercial self-host licence for production use. The repository includes an evaluation licence valid until 18 Jan 2027.
- **Connected sources today:** CSV, Google Sheets, Postgres, Snowflake, Databricks Genie, product HTTP APIs (OpenAPI lists detected), MCP servers (OAuth or bearer token), Jira, GitHub, Linear, PostHog, Slack channels and Fireflies call recordings.

**Coming:** one-click OAuth for data sources, SSO, identity matching across sources, action-level write-back to source systems, agents calling actions through MCP, pre-authenticated embed for signed-in outside users, and a wider catalogue of 25 connectors. Everything marked Coming is on the roadmap and is not shipped today.

## Pricing

No credits, no seats. A plan covers your builders and a set number of active apps and signed-in external users.

- **Design partner:** $500 a month, locked 12 months. 5 builders, 20 active apps, 500 external users a month.
- **Team:** $1,000 a month or $12,000 a year. 10 builders, 50 active apps, 2,000 external users a month, with overage per active app and per external user.

See [untl.fyi/pricing](https://untl.fyi/pricing) and [docs/unit-economics.md](docs/unit-economics.md). A self-hosted operator needs a signed commercial licence (see [licensing](licensing/README.md)).

## Built on Fireworks Nexus

- **Built with Nexus.** Most of Untl was built by coding agents whose every model call went through Fireworks Nexus Auto, many in parallel. Nexus Auto picked the model per reply, mostly DeepSeek V4.1 Flash ultrafast with some GLM 5.3.
- **What it cost.** The Nexus Savings page for the account, read on 20 Dec 2026 at 17:11 IST: 4.84 billion tokens in 14 days, $74 of Nexus spend against an estimated $1,872 for the same work on Claude Opus 5.5 ($1,798 saved, 96%), with a 98% cache hit rate.
- **Runs on Nexus.** Untl's own builder, repairs, summaries and answers call Nexus Auto at run time, so the hosted demo needs no model key. Every call returns a receipt: the model Nexus Auto picked, tokens, wall time and cost.
- **Measured.** On the connected-map builder set (12 prompts), 12 of 12 passed all six checks with a median build of 17.6 s. On the wider generator evaluation, the shipped instructions passed 52 to 56 of 72 runs (72% to 78%) across the first two rounds, and 115 of 144 runs (80%) in the third round after one save-on-opening rule; re-scored with checker version 5, all 288 third-round runs passed 241 (84%). A new app on the hosted demo takes about 1 minute (a 61 s live build on demo.untl.fyi on 20 Dec 2026). See [docs/eval](docs/eval/README.md).

Details, pull request counts and the run-time receipts are in [docs/nexus.md](docs/nexus.md).

## For judges: 3-minute tour

You need no licence, no account, no CRM and no model key. It runs on the hosted demo with made-up data. The full script, with what is staged, is in [docs/tour.md](docs/tour.md).

A demo workspace opens in the middle of a sales week for Juniper Data, a made-up vendor: two live proofs of concept (POCs) for prospects and one that already closed.

1. **A workspace in the middle of a real week.** Open [demo.untl.fyi](https://demo.untl.fyi/) and choose **Start a demo workspace**. It lands on **Home**: **Northwind: usage dashboard** and **Globex: approval flow** are live, **Brightline: sync preview** has ended. The banner says Globex ends in 1 day; choose **Extend up to 1 day**.
2. **The map is the permanent part.** Choose **Business map**. It opens on the graph: sources, shared business objects and the apps that use them. The bar at the top says **1 possible match in customer**; choose **Review matches** to see Northwind and NORTHWIND Inc waiting for **Same company** or **Different**.
3. **An app is a temporary view on the map.** Open **Northwind: usage dashboard** (Apps, or Recent in the side bar). It reads the shared **Usage** object; as the owner you see all 10 usage rows and a chart. The shield icon at the top right opens the **Contract**: what the app reads, what it may do, who signs in and when it ends.
4. **Each person sees only their rows.** In the Contract choose **Change access**. The rule reads "Each person sees rows where domain matches their email domain." In **Email to view as**, `ana@northwind.example` shows only Northwind's 6 rows; `ben@globex.example` shows only Globex's 4.
5. **The app ends by itself.** Scroll to **Until**: **Deal stage** is selected, and the app ends when the Northwind pilot, now in Proposal, closes.
6. **Every open and action is on record.** Close the drawer and open the **Activity** tab: opens, people and actions, with each View as recorded by name.
7. **The same rules hold for the next app.** Go back to all apps and open **Globex: approval flow**, then **Change access**, and view as `ben@globex.example`: he sees only the four requests from Globex, not the one from Northwind.
8. **When an app ends, the result goes back on the map.** Open **Brightline: sync preview**. The outcome page shows how long it ran and **The deal**: Brightline sync pilot, **Closed won**, with **Note on the deal** written on the deal. Under **Next**, **Promote to a spec** adds **Download the spec**; **Run it again**, **Save as a template** and **Reuse as a new app** are the other moves.
9. **A new app starts from a template, with no model call.** Choose **Templates** and filter by **Sales POCs**, **Partner and events**, **Ops consoles**, **Customer apps**, **Internal tools** or **Other**. **Partner and events** includes the Hackathon portal and the Buildathon portal (register, submit with proof, run demos and challenges, judge and publish). Any template opens as a draft with no model call. To build your own app with Nexus Auto, choose **New app** and describe it; the receipt names the model, tokens and wall time.

The workspace and its data expire after 24 hours. The CRM in the story is staged: no HubSpot or Salesforce account is connected.

To run Untl on your own machine instead, the repository includes a free evaluation licence, so a local run works out of the box. See [Run it locally](#run-it-locally).

## Known limits

- **Hosted allowance:** 50 Nexus Auto generations per demo workspace until 20 Jan 2027 (5 after that). A signed-up account gets 200 Nexus Auto calls per UTC day, and all hosted workspaces share 1,500 per UTC day, while judges use the demo (the defaults are 20 and 300). The spend ceiling still applies. At a limit, templates, saved templates and Model keys still work.
- **Own subdomain:** after the address goes live, DNS can take up to 15 minutes to answer everywhere.
- **Email sign-in codes** are sent with AWS SES, so a code can reach any address the app owner allows. Limits: 500 code emails per app per day, 20 wrong codes per email per day.
- **Deal check on the hosted service:** the stage is checked when someone opens the app after it changes, not at the exact minute.
- **Self-host and local runs need a licence.** The free evaluation licence in this repository works out of the box until 18 Jan 2027. Production use needs a commercial licence.
- **App tables belong to each app by default:** two apps with a Customer table keep two copies. Connected lists are shared. The owner can turn on **Shared objects** on the Business map (off by default); a table that names a map object then reads and writes one shared set of records that stays when apps close. Each app gets access only when the owner grants it.

## Run it locally

You need stable Rust (edition 2024), a C compiler, Node 22.23 or newer with npm, and a checkout that keeps symlinks. The repository includes `licensing/evaluation.license`: a free evaluation licence for judges, reviewers and anyone trying Untl, valid until 18 Jan 2027. Production use needs a commercial licence; to ask for one, open a GitHub issue on wicolian/untl titled "License request". From the repository root run

```sh
export UNTL_LICENSE_FILE="$PWD/licensing/evaluation.license"
(cd web && npm ci && npm run build)
(cd runtime && npm ci --ignore-scripts)
(cd sandbox && npm ci --ignore-scripts)
(cd sandbox/template && npm ci)
cargo run --locked
```

The first build takes about 2 minutes. Then open `http://127.0.0.1:4317` and create an account. Each local account owns one workspace, with no default user or bundled credentials. Set `UNTL_FIREWORKS_KEY` to use Nexus Auto locally. Without a licence the server stops at once with "Set UNTL_LICENSE_FILE to your signed Untl license." On a local server `GET /api/health` returns `{"ok":true}` with no session; the hosted service answers 401 there. Tests, health checks and recovery: [Run locally](docs/run-locally.md).

## Self-host in your own cloud

One image runs Untl on AWS, GCP, Azure, on-prem Kubernetes or a single VM, with the build sandbox in its own container that has no network access:

```sh
cp deploy/docker/env.example .env   # set UNTL_LICENSE_PATH, optionally UNTL_FIREWORKS_KEY
docker compose up -d --build
```

Kubernetes uses the Helm chart in `deploy/helm/untl`. See [Self-host](docs/self-host.md) for the security model, upgrade and backup.

## Agents quick start

Agents can draft apps, read results and push code versions. Drafting is off by default and an agent can never publish. In Studio open **Stand-ins**, choose **Connect an agent**, tick **Let this agent draft apps**, create a 24-hour token, and keep it out of prompts, files and version control.

```sh
export UNTL_OPERATOR_URL=http://127.0.0.1:4317
read -rs UNTL_AGENT_TOKEN && export UNTL_AGENT_TOKEN
node agent/untl.mjs draft '{"prompt":"Build a writing timer that saves each finished session."}'
```

MCP: `claude mcp add --transport stdio untl -- node "$PWD/agent/untl.mjs" mcp --studio`. Add `--deal` for `untl_promote_spec`. More in [agent/README.md](agent/README.md) and [Agents](docs/agents.md).

## Measured in this repository

| What | Measured | Source |
| --- | --- | --- |
| Time to build a one-page app with Nexus Auto | median 4.5 to 5.1 s | [docs/eval](docs/eval/README.md), round 3 |
| Time to build a React project app | about 10 to 15 s in typical local runs; 46 to 65 s on the hosted demo with the screenshot review (live builds, 21 Dec 2026); capped at 150 s and 24 replies | [docs/nexus.md](docs/nexus.md) |
| Model cost of one generated app | about $0.007 ($0.068 for 10 builds) | [docs/benchmarks.md](docs/benchmarks.md) |
| Cost to reuse a working app as a saved skill | 0 tokens, $0, no model call | [docs/benchmarks.md](docs/benchmarks.md) |
| Apps that pass all five browser checks | 127 of 144 (88%) with the corrected checker | [docs/eval](docs/eval/README.md) |
| Broken apps found and fixed by the first-seconds check | 10 of 10 found, 9 fixed, median 2.0 s added | [docs/eval](docs/eval/README.md) |

Model cost per app is measured; a person still spends time to describe, check and publish the app, which we did not measure. There are no customers yet: no figures here are revenue or usage.

## Evaluation

The generator evaluation builds each prompt with Nexus Auto on a local server, publishes the app, opens it at 390 px in a real browser, uses it once and reloads it. You need a licensed local server, `UNTL_FIREWORKS_KEY`, [agent-browser](https://github.com/vercel-labs/agent-browser) and `(cd runtime && npm ci --ignore-scripts)`. One 36-prompt run costs about $0.25 in Nexus calls. The reported outputs are the `generator-*.json` and `generator-*.md` files in [docs/eval](docs/eval/README.md); the method and every run are in its README.

## Limits

- **Data:** local state 256 KB; cloud state 64 KB. Preview up to 500 rows and 40 fields; up to 8 datasets per app.
- **Private server:** keep the listener private. Registration lacks email verification, password recovery, organization membership and public abuse controls. See [Security and limits](site/content/docs/security.md) and [Disclosure](docs/disclosure.md).

Permanent intelligence, temporary software.
