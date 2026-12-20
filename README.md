# Untl

**Anyone can generate an app. Untl decides what it may touch, who may use it, and when it ends.**

Untl is the governed runtime for disposable software on company data. Sales engineers ship a working POC of a missing feature by the next call, on the prospect's own subdomain, seeing only their rows, open until the deal closes. Any app, from Untl's template-first builder or imported from Claude, Lovable, v0 or Codex, gets the same three layers: the Business map, scoped actions, and a runtime with end-user sign-in, per-user rows and an end condition.

[Live demo](https://demo.untl.fyi/) | [Studio](https://app.untl.fyi/) | [Product site](https://untl.fyi/) | [Pricing](https://untl.fyi/pricing) | [Developer docs](site/content/docs) | [API reference](site/content/docs/api-reference.md) | [The deal loop](site/content/docs/deal-loop.md) | [Actions and row scoping](site/content/docs/actions-and-rows.md) | [Import and the manifest](site/content/docs/import.md) | [Security and limits](site/content/docs/security.md) | [Self-host](docs/self-host.md) | [Run locally](docs/run-locally.md) | [Agents](docs/agents.md) | [Unit economics](docs/unit-economics.md)

![Untl Studio: the app ledger with an Until line for every app](site/public/shots/ledger-light.png)

## The three layers

Every app on Untl runs on the same three layers. The builder is only one way in.

| Layer | What it does | Why a builder cannot skip it |
| --- | --- | --- |
| Business map | Connected sources become shared objects (Account, Deal, Ticket) that apps read through, never copy | Apps that copy data create silos and stale numbers. Delete an app and its data stays on the map |
| Scoped actions | Every write is a named action with a role check, an optional confirm, a required reason and a log entry | Generated code has no raw write path. A write to an undeclared table is refused and undone |
| Runtime | Hosted sandbox, end-user sign-in, per-user row scoping checked on the server, embed or own subdomain, end condition | Lovable and Claude output has no auth, tenancy or retirement |

The signature is the **Until line**: a thin timeline from created to now to the end condition, shown in the app ledger, the studio header, the Access sheet and the end-user footer. Beside every preview, the **Contract** panel says in plain words what the app may read, which actions it may take, who may sign in and when it ends.

## Who it is for

**Sales engineers at B2B data and dev-tool companies of 20 to 500 people.** Every active deal needs a working proof of a missing feature by the next call. Untl runs that POC on the vendor's connected product data, with the prospect signed in on the vendor's subdomain, and ends it when the deal closes.

The same runtime covers partner and event portals, ops consoles with confirmed writes, customer mini apps and stand-ins (see [Other uses](#other-uses)).

## Any builder in

**Untl's template-first builder.** Open a proven starter with no model call, then change it in plain words. Nexus Auto edits the template instead of writing from nothing, and every call has a receipt (model, replies, tokens, wall time). Starters include the three POC starters (custom dashboard, approval flow, integration preview), Sales POC, Admin console and Hackathon portal. Hold to talk voice input works in the prompt box, and Recall cites your Fireflies calls and Slack messages in the build chat.

**Import from Claude, Lovable, v0 or Codex.** Paste a single HTML page or Claude artifact, upload a Lovable or v0 zip export, or point at a public GitHub repository from Codex. Untl reads it, proposes bindings to your map objects and shows them for confirmation. Confirmed, it runs with the same sign-in, rows, actions and end time as any other app. External scripts and requests to outside hosts are left out and listed as warnings; server code is not imported; the only server code an imported app runs is a named Untl action.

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
- **Self-host and open core.** One image with Docker Compose or Helm; workspaces, apps and results stay on your servers. The code is public, with a commercial self-host licence for production use. The repository includes an evaluation licence valid until 18 Jan 2027.
- **Connected sources today:** CSV, Google Sheets, Postgres, Snowflake, Databricks Genie, HTTP API, Jira, GitHub, Slack channels and Fireflies call recordings.

**Coming:** one-click OAuth for data sources, SSO, identity matching across sources, action-level write-back to source systems, agents calling actions through MCP, pre-authenticated embed for signed-in outside users, and a wider catalogue of 25 connectors. Everything marked Coming is on the roadmap and is not shipped today.

## Pricing

No credits, no seats. A plan covers your builders and a set number of active apps and signed-in external users.

- **Design partner:** $500 a month, locked 12 months. 5 builders, 20 active apps, 500 external users a month.
- **Team:** $1,000 a month or $12,000 a year. 10 builders, 50 active apps, 2,000 external users a month, with overage per active app and per external user.

See [untl.fyi/pricing](https://untl.fyi/pricing) and [docs/unit-economics.md](docs/unit-economics.md). A self-hosted operator needs a signed commercial licence (see [licensing](licensing/README.md)).

## For judges: 3-minute tour

You need no licence, no account, no CRM and no model key. It runs on the hosted demo with made-up data. The full script, with what is staged, is in [docs/tour.md](docs/tour.md).

A demo workspace opens in the middle of a sales week for Juniper Data, a made-up vendor: two live proofs of concept (POCs) for prospects and one that already closed.

1. Open [demo.untl.fyi](https://demo.untl.fyi/) and choose **Start a demo workspace**. **Your apps** lists **Northwind: usage dashboard** and **Globex: approval flow** (live) and **Brightline: sync preview** (ended), with who uses each, opens and when it ends.
2. Choose **Business map**. Accounts, contacts, deals, tickets and product usage are linked by account. Choose **Graph**, then **Review matches**: Northwind and NORTHWIND Inc wait for **Same company** or **Different**.
3. Open **Northwind: usage dashboard**. As the owner you see all 10 usage rows. The **Contract** panel says what the app reads, the row rule and when it ends.
4. Choose **Change access**. The rule reads "Each person sees rows where domain matches their email domain." **View as** `ana@northwind.example` shows only Northwind's 6 rows; `ben@globex.example` shows only Globex's 4. **Until** is the deal stage: the app ends when the Northwind deal, now in Proposal, closes.
5. Open the **Activity** tab: opens, people and actions, including Ana's.
6. Open **Globex: approval flow**, **Change access**, and view as `ben@globex.example`: only the Globex requests.
7. Open **Brightline: sync preview**. The outcome page shows how long it ran and **The deal**: Brightline sync pilot, **Closed won**, with the result written on the deal. **Next** offers **Run it again**, **Save as a template** and **Promote to a spec**.
8. Choose **Templates** and filter by **Sales POCs**, **Partner and events**, **Ops consoles**, **Customer apps**, **Internal tools** or **Other**. **Partner and events** includes the Hackathon portal and the Buildathon portal (register, submit with proof, run demos and challenges, judge and publish). Any template opens with no model call. To build your own app with Nexus Auto, type a prompt on the home screen; the receipt names the model, tokens and wall time.

The workspace and its data expire after 24 hours. The CRM in the story is staged: no HubSpot or Salesforce account is connected.

To run Untl on your own machine instead, the repository includes a free evaluation licence, so a local run works out of the box. See [Run it locally](#run-it-locally).

## Known limits

- **Hosted demo allowance:** 5 Nexus Auto calls per demo workspace, and 300 Nexus Auto calls per UTC day across all hosted workspaces. At a limit, templates, saved templates and Model keys still work.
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
| Time to build a React project app | about 10 to 15 s in typical runs; capped at 150 s and 24 replies | [docs/nexus.md](docs/nexus.md) |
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
