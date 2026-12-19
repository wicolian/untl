# Untl

Connect your business data once. Untl turns it into one **Business map**: the sources you connected, the business objects in them (such as Customer, Order, Invoice and Ticket), how those objects link, and which apps use them. On that map you build short-lived apps with AI (Nexus Auto). Connected lists are shared by every app; each app keeps its own tables. When an app closes, its results can come back as a list, and confirmed actions write back to the source. Each app retires on a date you set. The lists stay. Apps retire.

You ship each app where its users are: embedded in your own product with one script tag, on your own subdomain with email sign-in for your end users, or handed to your agents. Untl runs as a hosted service, in your own AWS account, or self-hosted on one image.

[Live demo](https://demo.untl.fyi/) | [Studio](https://app.untl.fyi/) | [Product site](https://untl.fyi/) | [Developer docs](site/content/docs) (built into the `/docs/` pages of the [site](site/)) | [API reference](site/content/docs/api-reference.md) | [Guides](docs/guides.md) | [Nexus details](docs/nexus.md) | [Evaluation](docs/eval/README.md) | [Security and limits](docs/security.md) | [Run locally](docs/run-locally.md) | [Self-host](docs/self-host.md) | [Agents](docs/agents.md) | [Disclosure](docs/disclosure.md)

![Untl Studio showing a generated app and its Nexus receipt](docs/studio.png)

## For judges: 2-minute tour

You need no license and no account for this tour. It runs on the hosted demo.

1. Open [demo.untl.fyi](https://demo.untl.fyi/) and choose **Start a demo workspace**. No signup. The workspace and its data expire after 24 hours. Demo data is synthetic.
2. In the sidebar, open **Business map**. It shows sources, objects, links and the apps that use them. If the map is empty, open **Templates** in the sidebar, open **Support surge desk** (no model call), then come back to **Business map**.
3. Open **New app**, keep **Nexus Auto** as the model and type "Build a writing timer with 5, 15 and 25 minute presets and a field to save my goal." Press Enter or the arrow button (**Generate app**). The chat shows each build step as it happens. A build takes about 10 to 15 seconds and the numbers change from run to run. Read the receipt under the result. It looks like `Nexus Auto → deepseek-v4p1-flash-1214-ultrafast · 4 replies · 65,241 reported tokens · 11.0 s`. The **Nexus** screen lists every receipt and the totals.
4. Choose **Publish**. Pick an end time (**1 day**, **3 days**, **1 week** or **Pick a time**) and publish. The link shows in the **App link** box. Choose **Open**, save a goal and see it saved.
5. Choose **Share**, then open **Domain and sign-in**. This is how an owner puts the app on a subdomain such as `support.example.com`, with email one-time-code sign-in and a rule for who may sign in. You do not need to change DNS for the tour: the panel shows the records an owner adds and the status of each.
6. Optional: **Close app** ends guest access at once. A new visit to the link shows **This link has closed**. The results stay with the owner: **Use as a source**, **Results report**, **Run again**, or **Save as skill** from the app menu to reuse the app with no model call.

To run Untl on your own machine instead, the repository includes a free evaluation license, so a local run works out of the box. See [Run it locally](#run-it-locally).

## Known limits

- **Hosted demo allowance:** 5 Nexus Auto calls per demo workspace, and 300 Nexus Auto calls per UTC day across all hosted workspaces. At a limit, templates, saved skills and Model keys still work.
- **Own subdomain:** after the address goes live, DNS can take up to 15 minutes to answer everywhere.
- **Email sign-in codes** are sent with AWS SES (production access, granted 19 Dec 2026), so a code can reach any address the app owner allows. Limits: 500 code emails per app per day, 20 wrong codes per email per day.
- **Self-host and local runs need a license.** The free evaluation license in this repository works out of the box until 18 Jan 2027. Production use needs a commercial license.
- **Not built yet:** Slack as a data source and call recordings. The site marks both as Coming.
- **App tables belong to each app by default:** two apps with a Customer table keep two copies. Connected lists are shared. The owner can turn on **Shared objects** on the Business map (off by default); a table that names a map object (`"object": "customer"`) then reads and writes one shared set of records that stays when apps close, on hosted and self-hosted servers. Each app gets access only when the owner grants it ([design](docs/design/map-store.md)).

## Business case

**Who buys.** A startup or small business team that needs small internal or customer-facing apps on its own data: a support desk for a surge, an order review, an invoice chase, a sign-up or a poll. Often the team also wants to show the app to its own customers inside its product.

**What it replaces.** Today such an app costs an engineer a week or two, or one more SaaS tool that copies the data into another place and stays after the job is done. With Untl the data is connected once as lists that every app shares, and each app closes on its own date; its results can come back as a list.

**Pricing.** There are no published prices yet. A self-hosted operator needs a signed commercial license (see [licensing](licensing/README.md)). The hosted plan code runs only in Stripe test mode and is off on the hosted site, so we do not quote it as a price.

**Measured benefit.** Every number here comes from a file in this repository.

| What | Measured | Source |
| --- | --- | --- |
| Time to build a one-page app with Nexus Auto | median 4.5 to 5.1 s | [docs/eval](docs/eval/README.md), round 3 |
| Time to build a React project app | about 10 to 15 s in typical runs; capped at 150 s and 24 replies | receipt above; [docs/nexus.md](docs/nexus.md) |
| Model cost of one generated app | about $0.007 ($0.068 for 10 builds) | [docs/benchmarks.md](docs/benchmarks.md) |
| Cost to reuse a working app as a saved skill | 0 tokens, $0, no model call | [docs/benchmarks.md](docs/benchmarks.md) |
| Apps that pass all five browser checks | 127 of 144 (88%) with the corrected checker; 115 of 144 (80%) before the fix | [docs/eval](docs/eval/README.md) |
| Broken apps found and fixed by the first-seconds check | 10 of 10 found, 9 fixed, median 2.0 s added | [docs/eval](docs/eval/README.md) |
| Cost of one 36-prompt evaluation run | $0.22 to $0.29 | [docs/eval](docs/eval/README.md) |

**Assumptions.** We assume a small internal app costs an engineer 5 to 10 working days today; this is our estimate, not a measurement. Model cost per app is measured; a person still spends time to describe, check and publish the app, which we did not measure. At the measured rate, 20 one-page apps a month cost about $0.14 in model calls. The build time and the pass rate change from run to run, so we show ranges.

**What one small app costs, with and without Untl.** Assumptions, not measurements: an engineer day costs $400 fully loaded, a small internal app takes 5 to 10 engineer days today, and with Untl a person spends about 30 minutes to describe, check and publish it (we did not measure that time). The model cost is measured.

| | Engineer builds it | With Untl |
| --- | --- | --- |
| Time to a working link | 5 to 10 working days | about 30 minutes of a person's time, 5 to 15 s of build |
| Cost of one app | $2,000 to $4,000 | about $25 of a person's time plus $0.007 of model calls |
| 20 small apps a month | $40,000 to $80,000 | about $500 plus $0.14 of model calls |
| When the job ends | the app stays and someone maintains it | the app closes on its date; its results come back as a list |

**Who starts first, and how a pilot starts today.** The first customer we target is a 10 to 200 person B2B company whose ops or support team asks engineering for small apps every week. A pilot needs no call: sign up at [app.untl.fyi](https://app.untl.fyi/), connect one list (a CSV is enough), build one app and share its link. For data that must stay in-house, run the self-hosted image with the evaluation license. We are not charging yet; pricing will follow the first pilots.

## What Nexus does in each step

Nexus Auto picks the model. Every receipt shows the source, the model Nexus chose, tokens, wall time, whether the model was Ultra-fast, and cost when Fireworks returns it. The **Nexus** screen keeps the last 50 receipts per workspace, with no prompt text and no rows, plus totals. See [Nexus details](docs/nexus.md).

| Step | What is sent | What the receipt shows |
| --- | --- | --- |
| Generate app (project builder) | Prompt, approved dataset names, fields, counts, relationships. No rows. Build errors go back until the build passes. | Nexus Auto, model, replies, tokens, wall time, cost if returned. |
| Revise, Translate, Component layout | App or layout request, attached data structure, change request. | Same fields. |
| Fix with Nexus, automatic fix after Generate | Error and current source; reply is small exact edits. | Same fields. Both receipts shown when the fix succeeds. |
| Summarize results, Ask about these results | Title, fields, up to 200 result rows, one question up to 300 characters. | Same fields, saved with the app. |
| Search past results, Ask about these | Query and the top matching closed-app rows, up to 200. | Same fields; names the apps used. |
| Agent draft | Prompt from an agent with the drafting permission. | Same fields. |

## Models and configuration

| Setting | Value |
| --- | --- |
| Default model | Nexus Auto. Untl sends `model: "auto"` to Fireworks Nexus and the receipt names the model Nexus chose, usually `deepseek-v4p1-flash-1214-ultrafast`. |
| Model keys (bring your own key) | OpenAI, Anthropic, Google Gemini, OpenRouter, Fireworks or Vercel AI Gateway. The key stays in the open tab and passes through the operator for each model call. Receipts say "Your ... key". |
| `UNTL_LICENSE_FILE` | Required for a local or self-hosted server. Absolute path to a signed license. |
| `UNTL_FIREWORKS_KEY` | Optional. Turns on Nexus Auto on a local server. Without it, templates, saved skills, your own HTML and Model keys still work. |
| `UNTL_PLAN_LIMIT` | Optional. Nexus generation attempts per process, default 20. Resets on restart. Not a dollar limit. |
| `UNTL_ADDR` | Optional. Listener address, default `127.0.0.1:4317`. Must be a loopback address. |
| `UNTL_DB` | Optional. SQLite state file, default `.untl/state.sqlite3`. |

## How it fits together

```mermaid
flowchart LR
  S[Sources: Postgres, HTTP API, Jira, GitHub, Sheets, CSV] --> M[Business map]
  M --> A[Short-lived apps built with Nexus Auto]
  A -->|results and confirmed writes| M
  A --> E[Embed in your product]
  A --> D[Your own subdomain with email sign-in]
  A --> G[Agents and Claude]
  A --> N[Nexus Auto on Fireworks]
```

The hosted service runs on AWS: a Node Lambda in front of the Rust operator, DynamoDB for state, a guest runtime Lambda for app links, a microVM build sandbox, and the host Nexus key in SSM (never in the browser, Terraform, logs or Git). A local server is the same Rust operator with SQLite.

## Run it locally

You need stable Rust (edition 2024), a C compiler, Node 22.23 or newer with npm, and a checkout that keeps symlinks. The repository includes `licensing/evaluation.license`: a free evaluation license for judges, reviewers and anyone trying Untl, valid until 18 Jan 2027. Production use needs a commercial license; to ask for one, open a GitHub issue on wicolian/untl titled "License request". From the repository root run

```sh
export UNTL_LICENSE_FILE="$PWD/licensing/evaluation.license"
(cd web && npm ci && npm run build)
(cd runtime && npm ci --ignore-scripts)
cargo run --locked
```

The first build takes about 2 minutes. Then open `http://127.0.0.1:4317` and create an account. Each local account owns one workspace, with no default user or bundled credentials. Set `UNTL_FIREWORKS_KEY` to use Nexus Auto locally. Without a license the server stops at once with "Set UNTL_LICENSE_FILE to your signed Untl license." On a local server `GET /api/health` returns `{"ok":true}` with no session; the hosted service answers 401 there. Tests, health checks and recovery: [Run locally](docs/run-locally.md).

## Self-host in your own cloud

One image runs Untl on AWS, GCP, Azure, on-prem Kubernetes or a single VM, with the build sandbox in its own container that has no network access:

```sh
cp deploy/docker/env.example .env   # set UNTL_LICENSE_PATH, optionally UNTL_FIREWORKS_KEY
docker compose up -d --build
```

Kubernetes uses the Helm chart in `deploy/helm/untl`. See [Self-host](docs/self-host.md) for the security model, upgrade and backup.

## Agents quick start

Agents can draft apps, read results and push code versions. Drafting is off by default and an agent can never publish. In Studio open **Stand-ins → Connect an agent**, tick **Let this agent draft apps**, create a 24-hour token, and keep it out of prompts, files and version control.

```sh
export UNTL_OPERATOR_URL=http://127.0.0.1:4317
read -rs UNTL_AGENT_TOKEN && export UNTL_AGENT_TOKEN
node agent/untl.mjs draft '{"prompt":"Build a writing timer that saves each finished session."}'
```

MCP: `claude mcp add --transport stdio untl -- node "$PWD/agent/untl.mjs" mcp --studio`. More in [agent/README.md](agent/README.md) and [Agents](docs/agents.md).

## Evaluation

The generator evaluation builds each prompt with Nexus Auto on a local server, publishes the app, opens it at 390 px in a real browser, uses it once and reloads it. You need a licensed local server, `UNTL_FIREWORKS_KEY`, [agent-browser](https://github.com/vercel-labs/agent-browser) and `(cd runtime && npm ci --ignore-scripts)`. One 36-prompt run costs about $0.25 in Nexus calls. The reported outputs are the `generator-*.json` and `generator-*.md` files in [docs/eval](docs/eval/README.md); the method and every run are in its README.

## Limits

- **Data:** local state 256 KB; cloud state 64 KB. Preview up to 500 rows and 40 fields; up to 8 datasets per app.
- **Private server:** keep the listener private. Registration lacks email verification, password recovery, organization membership and public abuse controls. See [Security and limits](docs/security.md) and [Disclosure](docs/disclosure.md).
