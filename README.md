# Untl

Describe a temporary web app. Attach only the records it needs, try it in a preview, then launch it with an end time. Share one link and save the results. Reuse a working app as a skill without generating it again.

[Studio](https://app.untl.fyi/) · [24-hour demo](https://demo.untl.fyi/) · [Product site](https://untl.fyi/) · [Guided workflows and sample data](templates/README.md)

## For judges

Open [demo.untl.fyi](https://demo.untl.fyi/) and choose **Start a demo workspace**. No signup is needed; the workspace is random and expires after 24 hours. The host Nexus key is available there with a durable allowance: 5 Nexus Auto generations per demo workspace and 150 Nexus Auto calls per UTC day across all hosted workspaces. Signed-up accounts get 20 Nexus Auto calls a day on the hosted server.

The 3-minute path:

1. **Ask Nexus Auto for an app.** Under **New app**, choose **Nexus Auto** and type a prompt, for example “Build a writing timer with 5, 15 and 25 minute presets and a field to save my goal.” Choose **Generate app**.
2. **See the receipt.** One line under the result shows the model Nexus Auto picked, the token count and the wall time: `Nexus Auto → deepseek-v4p1-flash-1214-ultrafast · 5,121 tokens · 4.3 s`. The **Nexus** screen in the sidebar lists the workspace’s recent receipts and totals.
3. **Launch with a deadline.** Choose **Launch**, pick who can open it, set an end time and confirm. On the app view, **Copy link** gives you the participant link (assigned launches offer **Copy participant link**).
4. **Act as a participant.** Open that link, use the app (save a goal, submit an answer) and see your result saved.
5. **Watch it close.** Choose **Close app** on the owner view, or wait for the deadline. The participant link then shows **This app has closed** (assigned participants see **Your access has ended**).
6. **Reuse the results.** Choose **Save results as data** to keep the closed app’s table as a source, or **Save skill** to keep the app code for another run without a model call.

What is synthetic: the demo workspace, the sample datasets under **Connections → Add data** (ten fictional registrations across four teams) and the stock-count example are made-up data. Nothing is sent to a real warehouse, inbox or third-party system. The model calls are real Fireworks Nexus Auto calls and are counted against the shared daily ceiling; when a limit is reached, Studio says so and offers saved skills, templates and your own model key, none of which need a Nexus call.

## How Untl uses Fireworks Nexus

### Build time

Most of Untl was built before this final stretch with Codex and Claude directly, plus 38 Fireworks Nexus Auto calls that produced implementation drafts (the manifest compiler, provider adapter, workflow editor, operator controls, template codec, custom app generation prompt, projection helpers, Slack pairing, deadline parsing and email skills). The final stretch (rounds 1 to 4: the Nexus receipts, hosted demo allowance and docs; cost on receipts, Summarize results, Fix with Nexus, starter prompts and the demo smoke test; Ask about these results, Translate and the per-account allowance; and Nexus retry plus judge path polish) was built by a Claude Code agent routed only through Nexus Auto, which served open-weight models on Fireworks: about 1,000 calls, all routed to `deepseek-v4p1-flash-1214-ultrafast`. The Nexus dashboard shows 71.89M tokens for Dec 16 to 17 across all Nexus use, and the Pro pass meter reads under 1% used.

### Run time

By default, every planner, generator, repair and layout call Untl makes at run time goes through Nexus Auto: planner and guided plan calls, custom app generation, repairs, component layout and release notes. Each call returns a receipt with the requested model (`auto`), the model Nexus Auto picked (from the response `model` field), prompt and completion tokens, wall time in ms and whether it was an Ultra-fast model. Studio shows the receipt beside the result and keeps the last 50 per workspace, newest first, with no prompt text and no data rows, plus totals (calls, tokens, models used) on the **Nexus** screen. **Model keys** lets a user bring their own provider key and model; those calls show their provider and model the same way, but are labelled as the user’s key, not Nexus. The optional private planning advisor is separate: it calls Claude and OpenAI with operator keys and Nexus Auto combines the result into an editable brief. The Fireworks response also includes `usage.cost`; Untl stores it on the receipt as `costUsd` when the provider returns it, shows it on the receipt line (for example `· $0.00509550`) and adds the total cost on the **Nexus** screen next to calls and tokens. Bring-your-own-key receipts show a cost only when their provider returns one, and no price is estimated. Owners of an app with results can choose **Summarize results** to send the app title, field names and up to 200 result rows to Nexus Auto and get a plain summary of totals, what stands out and what is still missing, with its receipt saved with the app. When the live preview of a generated app throws a JavaScript error, Studio shows one quiet line and **Fix with Nexus** sends the error and the current source through the repair path to Nexus Auto and shows the new draft with its receipt. Under the saved summary, **Ask about these results** sends one question (up to 300 characters) with up to 200 result rows to Nexus Auto and shows the answer with its receipt; the last three answers are kept with the app. Under **Revise** on a draft, a **Translate** menu (Tamil, Hindi, Spanish, French) sends the existing revision request through Nexus Auto and shows the receipt. On the hosted server, when signed-up accounts are enabled, each signed-up account gets 20 Nexus Auto calls per UTC day in addition to the shared 150-call daily ceiling; reaching it shows the same no-model options. Across all Nexus use, the Nexus dashboard shows 71.89M tokens for Dec 16 to 17, and the Pro pass meter reads under 1% used.

## Run privately on Linux

Install a [signed operator license](licensing/README.md) before starting the server. For the hosted build see [Hosted Studio](operator/README.md). Use a current stable Rust toolchain (edition 2024), a C compiler, Node 22.23 or newer with npm, and a checkout that preserves symlinks. From the repository root run

```sh
(cd web && npm ci && npm run build)
cargo run --locked
```

Open the loopback address on port 4317. Each local account owns one workspace. The Rust server serves the built React client and stores state in SQLite. It has no default user or bundled credentials.

## Cover a gap with a stand-in

Open **Stand-ins** to reserve a slot for a temporary job. Record the gap, deadline and optional run limit. Give your [CLI or MCP client](agent/README.md) a short-lived token under **Connect an agent**. The agent does the work, then submits the result with a stable event ID. Duplicate delivery counts once. A stand-in retires on the goal, the deadline or manual handback. Restarting creates a new scorecard and keeps earlier revisions.

When multiple agents share a job, use the [inbox](agent/README.md#coordinate-workers-with-an-inbox) to claim each input before execution. A replacement can claim it when the first attempt expires. Check the downstream service for earlier side effects before retrying.

The account can have one active stand-in per slot. The slot is a name, not permission to write to a third-party system. Vendor recovery signals, direct GitHub checks and subscription changes require separate integrations. Only report comparison results when an independent reference exists.

## Three ways to start

- **New app** generates an interactive HTML, CSS and JavaScript document from a prompt using the selected model. Source data is optional. Try “Build a writing timer with 5, 15 and 25 minute presets and a field to save my goal.” Preview edits are temporary. Review the source, give it a deadline, then launch.
- **Ready-made apps** offers eight jobs with clearly fictional sample data: event check-in, team poll, stock count follow-up, shift swap, customer feedback, equipment loan, training sign-up and incident log. Each opens without a model call and its HTML loads only when chosen.
- **My skills** stores the user's own reusable documents. Campaign studio prepares newsletter drafts, checks subscriber lists and archives campaigns. Customer lifecycle prepares welcome, reply and offboarding drafts. Neither sends email or handles mail delivery. Reopen a skill without an inference call. Revisions or repairs use the selected provider. To move a skill to another workspace, download its JSON and paste it under **Use your own HTML or skill JSON**. Skills carry title and code only. Review code for private text before sharing.
- **Workflows** offers dedicated review, check-in and awards screens with per-person grants, scoring, automatic completion and the versioned untl/v1 manifest. These use a separate list importer and planner. The guided planner supports the host's Nexus key or local template mode. [Try the five-project walkthrough](templates/README.md).

In **Stand-ins → Worker activity**, queue a task for a connected worker and inspect attempts, plan revisions, usage and checks. Use the [worker journal](agent/README.md#recover-a-worker) to recover an incomplete task and verify whether a pending Sheets delivery has a receipt. No external worker starts automatically.

## Compose an app from connected records

After attaching data, choose **Component view** to have Nexus or your own provider arrange a review queue, comparison, summary and searchable table. Untl renders a validated layout with local shadcn/ui components. Change themes and reuse a saved skill without another model call. [Try a layout without AI and see the supported bindings](web/src/ui/README.md).

## Count stock and follow up on differences

Start with an inventory file or the [fictional stock-count example](templates/stock-count.csv). In **Connections → Add data**, import the file, choose `sku` as the unique key and approve the fields. Leave out `supplier_ref`. Use a separate ID per item and site.

1. In **New app → Stock count**, confirm the ID, site, item and expected quantity. The skill uses the built-in counter and server rules without a model call. Choose a keyed dataset with up to 100 rows and integer quantities from 0 through 99,999,999. Large values or long labels can hit runtime size limits earlier.
2. Choose **Launch**. Assign each person their own rows using their verified Untl account ID. The completion rule covers assigned rows only. Rehearse each view and approve the launch. A cloud runtime is required.
3. Open the participant link while signed in. Switch the counter between English and Tamil. The participant sees the assigned item, ID and site. The server compares the quantity privately. A first count of 22 for 24 mugs requests a recount. A second count of 23 settles the item with a difference of −1. Enter zero explicitly for empty stock.
4. The owner can filter the reconciliation table to exceptions. The last required entry closes the app. Closing early or reaching the deadline leaves unfinished rows pending. Revoking a recipient leaves their unfinished work pending until the owner reassigns it or closes the job.
5. Choose **Use results as data** to keep the table as a source. **Start next count** creates a separate dataset from final quantities, using the previous expected value for pending items. Choose all items or just differences and pending items. The next app needs new assignments and approval.

The recount is a single child task inside the original job. It uses the same signed-in link and deadline. A recorded count is a participant statement. Untl does not independently verify physical inventory or modify a warehouse.

## Choose how long to keep results

In **Apps → Archive settings**, choose manual deletion or 1, 7, 30 or 90 days after an app closes. Manual deletion is the default. The workspace setting applies to future Studio and Slack miniapps. A launch captures the current setting. Changing it later leaves existing apps alone. The demo workspace still expires after 24 hours.

Closing an app ends guest access. The archive period starts when it closes, even if you stop it early. A day means 24 hours. The Apps list shows any scheduled deletion. The cleanup worker can run later during an outage or a backlog. Before deletion, open the closed app and choose **Export archive**. The private JSON includes source, results and available scope and review information. It can include assigned account IDs and sensitive literals. Keep this file private. The ordinary **Export state** option downloads only the saved state.

To remove a closed archive early, choose **Delete archive**, type **DELETE** and confirm. Deletion removes the app, its local snapshot, saved results, review details, app-specific receipts, queued deliveries and runtime recovery state. It leaves minimal metadata to recognize repeated cleanup requests. A delivery already in flight may still finish.

Independent datasets, copies saved as skills, separate workflow and stand-in records, downloaded files, messages, external integrations and backups have their own lifetimes. Deleting an archive cannot recall those copies. Disconnect an assigned domain and remove its DNS record separately.

## Share a layout between teams

On a component draft or your launched app, choose **Share template → Download template**. The file contains block order, theme and field roles such as a display name and a unique ID. It omits your titles, field names, data, code, provider settings, previous decisions, permissions and deadlines. A custom HTML skill uses a separate source download and can include sensitive literals. Inspect it before sharing.

In the receiving workspace, choose **Import template** on the new app page. Open the JSON file or paste it. Choose your own app name and dataset, then map each role to a different field. A review uses the unique key of your dataset. Only the selected columns enter the preview. Untl builds the action from its local component registry without calling a model. Choose an audience, end time and any embed site again. Run a new rehearsal before launching a review.

For a first run without a file, select **Try a review layout**. Connect a dataset with a unique ID, a display field and one detail field. A review launch requires the cloud runtime.

## Test a version before sharing

Choose **Launch** and set the audience, fields, embed origin and end time. In cloud Studio, choose **Test before launch** for a server action or **Preview privately** for a browser-only app. Switch between desktop and phone widths. Check the rows and fields for each person. The preview shows the selected data, so share your screen only with people allowed to see it.

For a server action, try up to three steps in the preview or enter sample JSON. The private runtime starts from empty state on each run. It accepts object state and an object result without an explicit failure. **Replay and compare** checks the structure and values of each output and state against the first run. This checks repeatability on your examples. You decide whether the answers are right.

If the action fails to execute, a configured provider can propose one repair to custom server code per rehearsal. It receives the action source and a general failure description. Keep sensitive values out of the source. Untl reruns the failed sequence and checks earlier successful steps before showing the proposal. Review both versions. Applying a repair clears all approvals, and you can restore the original.

Confirm each view and approve the launch. A check lasts up to 15 minutes. Changing code, data, access, host or deadline requires a fresh check. The owner keeps a summary with hashes of test inputs and results. The live app starts empty. Direct API and Slack launches can still run without a checked review.

## Give people separate records

To host an assigned review at a dedicated HTTPS address, see [Custom domains](infra/site/README.md). The workspace owner verifies DNS and the operator configures TLS.

To put the review inside your own product, see [Embed an assigned miniapp](sdk/README.md#embed-an-assigned-miniapp-in-your-product).

In a cloud workspace, ask each recipient to sign in and choose **Account ID** in the sidebar. Confirm the ID directly with that person through a trusted channel. Untl checks the signed-in account. The ID alone cannot open a record, and a typed email address does not verify employment or identity.

Attach a dataset with its unique key. Choose **Launch → Assigned people**. Pick the primary dataset, give each person a label and select rows and fields. Records you leave unassigned stay out of the app. Selecting a linked field can also include matching records from related datasets, following outgoing links only. Review this scope before launch. Everyone receives the same app code and title, so keep private values out of both.

Send the same participant link to the assigned accounts. Each sees a separate snapshot and saves independent results. A server action receives only that person's projected records and state. Use **App details** to inspect results, shorten access, revoke or reassign. Reassigning to a new person starts with empty results and keeps the prior results in the organizer's history. Expiry prevents further access but cannot recall copies already seen or exported.

Each cloud app supports up to 20 assignees. The combined results and reassignment history must fit within 64 KB. Use separate launches for larger groups. Assigned apps require the cloud runtime. Shared links retain their original behavior.

## Deliver closed results to Google Sheets

Open a closed app as its owner and choose **Send to Sheets**. Choose a results table, a unique ID column and at least one other field. **Preview rows** shows the exact cells, including the closed app version, before contacting Google. For assigned apps, Untl combines the current assignments' results. It leaves previous assignment history and system account IDs out of the table. Check user-entered columns for private information yourself.

Use a private test spreadsheet. Enter its URL and a short-lived [Google access token](https://developers.google.com/workspace/sheets/api/scopes) with edit permission for this file. Prefer the file-specific drive.file scope when supported. The token is sent to the Untl operator for this check and delivery. It is never saved to the workspace database. Check who can see the spreadsheet before you approve.

**Check spreadsheet** shows the destination title and whether the new tab already exists. Your confirmation is valid for ten minutes and covers this destination, version, key and exact columns. After approval, Untl creates a separate tab in one [atomic batch](https://developers.google.com/workspace/sheets/api/guides/batch). It writes values as literal text, reads them back, and records a delivery receipt. Empty values and nulls appear as blank cells. The original sheets stay untouched.

If a request times out, preview the same results in the same spreadsheet again. Matching cells are verified without a second insertion. Conflicting cells, changed dimensions, a renamed tab or a missing previously delivered tab stop the operation. Review the existing sheet before trying another destination. A receipt records what Untl saw at verification time. Later manual edits are possible. Removing an app does not retract copies in Google Sheets.

Tables must have consistent flat rows with unique, nonblank text or integer IDs. Up to 500 rows and 40 selected fields are supported, with a 400 KB limit for the preview. Keep the column name `untl_version` available for the revision.

## Turn a product view into a sales preview

Choose **Connections → Connect product**. Name the view, describe what it means and choose the columns. You can start the description from the first 2,000 characters of a public GitHub README or a JSON, YAML, Markdown or text contract up to 512 KB. Review and edit this text before saving. Untl does not run repository code or keep a GitHub login.

Run the [outbound SDK](sdk/README.md) beside your application. It periodically reads an approved PostgreSQL view or your backend's read function. Each product gets a separate 90-day sync token. Your database credentials stay with the SDK. Refresh Connections to see the latest successful sync. The source is a versioned snapshot of up to 500 rows and 40 fields. It can be linked to other datasets with a key.

**Build a sales preview** opens a reusable data explorer with search, group comparisons, details and feedback. Select the fields a prospect may see. Studio asks for another review if the view changes before launch. Once launched the shared link keeps its original data. Anyone with that link can see the selected rows and shared state, including feedback. Use public-safe examples. You can also generate a different app using the same source.

To send feedback back, enable it when creating the view. After closing the app, open **Review feedback**, check the selected fields and approve a delivery. The SDK fetches it on its next sync and inserts it into a separate feedback table. A delivery is complete once the connector acknowledges it. A disconnected view retains a static snapshot. Disconnecting cancels pending deliveries, but cannot recall data already fetched.

### Optional private planning

On a private operator restricted through a trusted Tailscale proxy, an administrator can supply server-side Claude and OpenAI advisor keys alongside the existing Nexus configuration. The optional review action sends the typed question and selected view and field names to two read-only model calls in parallel. Nexus Auto combines available suggestions into an editable brief. No database rows, existing app source, or database credentials are appended. The user decides whether to use the brief. Each explicit review can incur charges at all three providers and uses one unit of the server planning allowance. Saved skills and the instant preview use no model calls.

## Connect existing business context

**Connections → Suggested links** looks for matching field names and declared unique keys in the records already saved in this workspace. It compares exact values locally. Suggestions require at least two matching keys and a match for at least 60% of nonblank rows. Review missing keys and repeated matches before confirming. A link only records the relationship. Each app still requires approval for its fields. The manual link editor is available when names differ or data is sparse.


Go to **Connections → Add data**. You can try two linked fictional datasets without credentials. The sample registrations have a team_id that links to teams.id. Choose **New app → Attach data**. Pick the team name and city, pick the registration role, then include both keys. Ask for a lunch checklist with one meal per registration, grouped by team and city. The demo has ten registrations across four teams.

- **Databricks Genie** takes a workspace URL, space ID, a question and a token authorized for that space. It starts a conversation, polls the message and reads one query attachment. Your question is sent to Databricks. Space title and description are offered as context where permitted. The connector imports a snapshot, not the entire Genie space or catalog. [Genie API](https://docs.databricks.com/api/genie/v1/genie-start-conversation)
- **Snowflake** takes the account host, a fully qualified semantic view, comma-separated dimensions and optionally metrics after a vertical bar. For example, use `teams.city | registrations.total_people`. Supply an OAuth token with read permissions and a default warehouse. This submits a bounded [semantic view query](https://docs.snowflake.com/en/sql-reference/constructs/semantic_view) via the [SQL API](https://docs.snowflake.com/en/developer-guide/sql-api/submitting-requests).
- **Google Sheets** reads a [single range](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/get) using a spreadsheet ID, A1 range with column headings, and an OAuth access token with read access.
- **CSV or JSON** accepts a pasted or uploaded table. Choose fields to keep. Set a unique key for datasets you want to reference and describe what the records represent.

External reads use the provider token for the current pull only. The server stores the approved snapshot, field labels, description, key and source reference. There is no scheduled refresh or OAuth consent flow. Remote calls can consume provider resources. Use only data you can share. The preview accepts up to 500 rows and 40 fields per dataset. Select up to eight datasets per custom app. Both ends of a relationship must be selected to include it.

Deleting a source removes its links in the workspace. Previously launched apps have a separate snapshot. No write-back to source systems occurs.

## Models and credentials

**Model keys** lets an operator supply an OpenAI, Anthropic, Gemini, OpenRouter, Vercel AI Gateway or Fireworks API key and model ID for custom app generation. Untl keeps that key in memory in the open tab until forgotten, signed out or reloaded. Generation passes it through the private server to the selected provider. Use only a trusted installation over HTTPS. Provider billing applies. A local key overrides Nexus for custom apps, so choose Nexus Auto for a Nexus demonstration.

For host-managed Nexus Auto set UNTL_FIREWORKS_KEY in the service environment using a secret store. The server shares a default allowance of 20 generation attempts per process. Set UNTL_PLAN_LIMIT to change it. A restart resets the counter. This is not a dollar limit. Leave the key unset to use skills, custom HTML, local guided templates or BYOK.

Generation sends the prompt, schema, descriptions, counts and eligible relationships to the chosen model. Data rows are excluded. Revision sends the current document, and optional repair uses a bounded set of exact substitutions. Prompts, descriptions and app code can themselves contain sensitive data. Keep secrets out of all three.

## App runtime and boundaries

The operator stays private. [Configure the AWS runtime](infra/README.md) for public guest links and server actions. [Connect Slack](slack/README.md) to request a plan in a thread and approve a launch there. Try `@Untl create seat booking for 20 minutes` or `/untl use skill "Stock check" for 2 hours`. The built-in booking example and named skills bypass inference. Other Slack requests use the operator’s Nexus Auto allowance.

A sandboxed browser frame renders the HTML, CSS and client JavaScript. It receives the selected snapshot through a message channel. In **Anyone with the link** mode all viewers see the same selected fields and shared state. With AWS enabled, anyone with the link can participate over the internet. Use non-sensitive records. Use guided review for per-person grants. Close or expiry stops further access but cannot recall copies. The operator retains source and results. Save eligible result tables as new sources or export the state.

- Read `untl.data`, `untl.links` and `untl.state`. For client-only apps use `await untl.save(next)` to replace state. Local state is limited to 256 KB. Cloud state is limited to 64 KB and must fit with the deployed snapshot. Resolve conflicting edits by reloading.
- With a server action call `await untl.run(input)`. A fresh QuickJS worker runs `function handle(input, state, data, links)` and expects `{state, output}`. Only the function can update state. The browser receives the output and updated state. Keep the function synchronous, validate inputs and never include credentials. The worker has no host APIs. Launch checks syntax and the entry point. It cannot guarantee correct logic. Test your app before sharing.
- Actions are disabled in draft preview. The runtime accepts 32 KB of server code and the operator limits the combined payload to 345 KB. Each action runs on demand, with no persistent container. See [execution limits](runtime/README.md).
- Saved skills carry a title, HTML and optional server code. They do not bundle the attached datasets, access grant or saved state. Review literal text in code before sharing.

UNTL_ADDR can override the loopback listener. UNTL_DB sets the private SQLite file, default .untl/state.sqlite3. UNTL_TAILNET_LOGIN optionally restricts access to an identity supplied by a trusted Tailscale Serve proxy. Do not expose the listener directly. Registration lacks email verification, password recovery, organization membership and public abuse controls. Keep it private.

## Verify

```sh
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
(cd web && npm test && npm run build)
(cd runtime && npm ci --ignore-scripts && npm test)
(cd slack && npm ci && npm test)
```

## Buildathon disclosure

The landing page, illustrative demo and planning preceded Nexus activation. Development used a custom coding harness calling Fireworks Nexus Auto to generate core implementation drafts including the manifest compiler, provider adapter, workflow editor, operator controls, template codec, custom app generation prompt, projection helpers, Slack pairing, deadline parsing and email skills. Codex and Claude assisted with the runtime, design, source import, guest screens, integration, corrections and verification. The live app can also use Nexus Auto for planning. Each use is distinct.

Geist and Geist Mono use the [SIL Open Font License](docs/fonts/OFL.txt). The interface uses Lucide icons. The landing page uses marks from GitHub, Linear, Google Sheets and Fireworks AI. All marks belong to their respective owners.

## Release scope

Untl is source-available. The published operator requires a signed license to run. Contact the publisher for commercial self-hosting terms. No open-source license is granted for the application. Existing third-party licenses continue to apply.
