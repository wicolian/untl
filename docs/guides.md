# Untl guides

Longer walkthroughs for each part of Untl. See the [README](../README.md) for the short start.

## Demo data

What is synthetic: the demo workspace, the sample datasets under **Connections → Add data** (ten fictional registrations across four teams) and the stock-count example are made-up data. Nothing is sent to a real warehouse, inbox or third-party system. The model calls are real Fireworks Nexus Auto calls and are counted against the shared daily ceiling; when a limit is reached, Studio says so and offers saved skills, templates and your own model key, none of which need a Nexus call.

## Three ways to start

- **New app** builds an app from a prompt using the selected model. With Nexus Auto the app is a small React project that the build sandbox type-checks and builds. Source data is optional. Try "Build a writing timer with 5, 15 and 25 minute presets and a field to save my goal." Review the result, then choose **Publish** and pick an end time (**1 day**, **3 days**, **1 week** or **Pick a time**). The link shows in the **App link** box with **Copy** and **Open**.
- **Templates** in the sidebar lists 17 starting points with clearly fictional sample data, among them Relief desk, Bid room, Support surge desk, event check-in, team poll, stock count follow-up, shift swap, customer feedback, equipment loan, training sign-up and incident log. Each opens without a model call. Edit it before you publish.
- **My skills** stores the user's own reusable documents. Campaign studio prepares newsletter drafts, checks subscriber lists and archives campaigns. Customer lifecycle prepares welcome, reply and offboarding drafts. Neither sends email or handles mail delivery. Reopen a skill without an inference call. Revisions or repairs use the selected provider. To move a skill to another workspace, download its JSON and paste it under **Use your own HTML or skill JSON**. Skills carry title and code only. Review code for private text before sharing.
- **Workflows** offers dedicated review, check-in and awards screens with per-person grants, scoring, automatic completion and the versioned untl/v1 manifest. These use a separate list importer and planner. The guided planner supports the host's Nexus key or local template mode. [Try the five-project walkthrough](../templates/README.md).

In **Stand-ins → Worker activity**, queue a task for a connected worker and inspect attempts, plan revisions, usage and checks. Use the [worker journal](../agent/README.md#recover-a-worker) to recover an incomplete task and verify whether a pending Sheets delivery has a receipt. No external worker starts automatically.

## Compose an app from connected records

After attaching data, choose **Component view** to have Nexus or your own provider arrange a review queue, comparison, summary and searchable table. Untl renders a validated layout with local shadcn/ui components. Change themes and reuse a saved skill without another model call. [Try a layout without AI and see the supported bindings](../web/src/ui/README.md).

## Count stock and follow up on differences

Start with an inventory file or the [fictional stock-count example](../templates/stock-count.csv). In **Connections → Add data**, import the file, choose `sku` as the unique key and approve the fields. Leave out `supplier_ref`. Use a separate ID per item and site.

1. In **New app → Stock count**, confirm the ID, site, item and expected quantity. The skill uses the built-in counter and server rules without a model call. Choose a keyed dataset with up to 100 rows and integer quantities from 0 through 99,999,999. Large values or long labels can hit runtime size limits earlier.
2. Choose **Launch**. Assign each person their own rows using their verified Untl account ID. The completion rule covers assigned rows only. Rehearse each view and approve the launch. A cloud runtime is required.
3. Open the participant link while signed in. Switch the counter between English and Tamil. The participant sees the assigned item, ID and site. The server compares the quantity privately. A first count of 22 for 24 mugs requests a recount. A second count of 23 settles the item with a difference of −1. Enter zero explicitly for empty stock.
4. The owner can filter the reconciliation table to exceptions. The last required entry closes the app. Closing early or reaching the deadline leaves unfinished rows pending. Revoking a recipient leaves their unfinished work pending until the owner reassigns it or closes the job. The same approved job shows three views with an English and Tamil switch: the site lead counter on a phone, the finance reconciliation table, and a one-question supplier view. The supplier view is a preview only and sends nothing.
5. Choose **Use results as data** to keep the table as a source. **Start next count** creates a separate dataset from final quantities, using the previous expected value for pending items. Choose all items or just differences and pending items. The next app needs new assignments and approval.

The recount is a single child task inside the original job. It uses the same signed-in link and deadline. A recorded count is a participant statement. Untl does not independently verify physical inventory or modify a warehouse.

## Share a layout between teams

On a component draft or your launched app, choose **Share template → Download template**. The file contains block order, theme and field roles such as a display name and a unique ID. It omits your titles, field names, data, code, provider settings, previous decisions, permissions and deadlines. A custom HTML skill uses a separate source download and can include sensitive literals. Inspect it before sharing.

In the receiving workspace, choose **Import template** on the new app page. Open the JSON file or paste it. The server checks that you own the workspace, the license is active and the file carries only a layout; extra fields such as data, code or keys are refused. There is no public catalog and no paid listing. Choose your own app name and dataset, then map each role to a different field. A review uses the unique key of your dataset. Only the selected columns enter the preview. Untl builds the action from its local component registry without calling a model. Choose an audience, end time and any embed site again. Run a new rehearsal before launching a review.

For a first run without a file, select **Try a review layout**. Connect a dataset with a unique ID, a display field and one detail field. A review launch requires the cloud runtime.

## Test a version before sharing

Choose **Launch** and set the audience, fields, embed origin and end time. In cloud Studio, choose **Test before launch** for a server action or **Preview privately** for a browser-only app. Switch between desktop and phone widths. Check the rows and fields for each person. The preview shows the selected data, so share your screen only with people allowed to see it.

For a server action, try up to three steps in the preview or enter sample JSON. The private runtime starts from empty state on each run. It accepts object state and an object result without an explicit failure. **Replay and compare** checks the structure and values of each output and state against the first run. This checks repeatability on your examples. You decide whether the answers are right.

If the action fails to execute, a configured provider can propose one repair to custom server code per rehearsal. It receives the action source and a general failure description. Keep sensitive values out of the source. Untl reruns the failed sequence and checks earlier successful steps before showing the proposal. Review both versions. Applying a repair clears all approvals, and you can restore the original.

Confirm each view and approve the launch. A check lasts up to 15 minutes. Changing code, data, access, host or deadline requires a fresh check. The owner keeps a summary with hashes of test inputs and results. The live app starts empty. Direct API and Slack launches can still run without a checked review.

## Give people separate records

To put a link app on your own subdomain, open **Share → Domain and sign-in** on the app. Enter a subdomain such as `support.example.com`, add the TXT record that proves you own it and the record that sends visitors to the app, then choose who may sign in: anyone who can read a code sent to their email, a list of emails, or one email domain. On the hosted service Untl requests the HTTPS certificate and connects the address; after it goes live, DNS can take up to 15 minutes to answer everywhere. Sign-in codes are sent by email with AWS SES. To host an assigned review at a dedicated HTTPS address, see [Custom domains](../infra/site/README.md).

To put the review inside your own product, see [Embed an assigned miniapp](../sdk/README.md#embed-an-assigned-miniapp-in-your-product).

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

Run the [outbound SDK](../sdk/README.md) beside your application. It periodically reads an approved PostgreSQL view or your backend's read function. Each product gets a separate 90-day sync token. Your database credentials stay with the SDK. Refresh Connections to see the latest successful sync. The source is a versioned snapshot of up to 500 rows and 40 fields. It can be linked to other datasets with a key.

**Build a sales preview** opens a reusable data explorer with search, group comparisons, details and feedback. Select the fields a prospect may see. Studio asks for another review if the view changes before launch. Once launched the shared link keeps its original data. Anyone with that link can see the selected rows and shared state, including feedback. Use public-safe examples. You can also generate a different app using the same source.

**Live requests** ask your SDK to run the approved view now instead of waiting for the next sync. Declare up to 10 allowed parameter names on the view. The request binds those values, your signed-in owner account, a deadline up to 24 hours and a row budget up to 500. Only the view name and allowed values travel; raw SQL is refused. The SDK answers pending requests through its `query(name, params, { rowBudget })` function and reports run time and rows. If rows differ from the current snapshot, the owner reviews them before they replace the data. A request that returns the same rows applies without another review. Disconnecting the view removes its requests.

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

## Record a decision on a closed app

Open a closed app you own. The results page shows one closed line, **Record a decision**, with a count when decisions exist. Open it to see the description, recorded decisions and the form. A decision records the approved result, your account, the time, the app source version, a reason and the exact saved result row you choose as evidence. Up to 100 decisions are kept per app. Search on the Apps page finds decisions by result, reason, who recorded it or the evidence row, and shows the same evidence row. Every search checks the signed-in owner again, and deleting the app removes its decisions and their evidence from storage and search.

## Run a job again and plan the next one

Open a closed app and choose **Run again**. Studio keeps the title, code, attached fields, audience and end time length from last time and shows a count such as "8 settings kept, 1 to check". Only what changed or needs a decision is listed. Each launch makes a new guest link and fresh access grants, and the app starts with empty results.

After you have run the same job title twice and both runs are closed, the Apps page offers one line: "You ran Team poll 2 times, about every 7 days." with a **Plan the next one** button. Save a plan with a next date and a limit, and cancel it at any time. A plan keeps only the field and person counts from the closed app, and it is removed with the app. It never starts a run by itself: on the date it shows as ready on the Apps page, and you choose Run again.

## Read-only checks after a build

Run `UNTL_COOKIE=... node scripts/checks.mjs draft.json [--escalate]` against a local server. Three read-only investigators run side by side (data map, tool contract, saved data), each with only its own context and no write right. Deterministic checks run first; a low-cost Nexus Auto call is used only for unresolved items and receives field names and counts only, never rows, names, emails or member IDs. The report keeps the draft reference hash and marks every proposal awaiting owner approval; nothing is applied. Parallel mode ran the three checks side by side then one model call for unresolved items; single mode sent one combined check to one model call. On the same five synthetic apps, parallel took 5,341 ms and 1,773 tokens in total, and single took 5,218 ms and 1,967 tokens, both $0.0011 (10 Nexus Auto calls, local server). That is 10% fewer tokens and no speed gain: the 123 ms gap is within normal model timing noise for one run of five apps. So the checks stay off the default build path. The hosted site runs the deterministic checks only and makes no model call here.

| App | Parallel ms | Single ms | Parallel tokens | Single tokens | Parallel cost USD | Single cost USD |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 1009 | 1108 | 355 | 376 | 0.0002 | 0.0002 |
| 2 | 1020 | 1190 | 374 | 408 | 0.0002 | 0.0003 |
| 3 | 1244 | 841 | 378 | 414 | 0.0002 | 0.0003 |
| 4 | 1001 | 1023 | 352 | 381 | 0.0002 | 0.0002 |
| 5 | 1067 | 1056 | 314 | 388 | 0.0002 | 0.0002 |

## Evidence, commitments and sample charges

Open an app on a local server and choose **Evidence and charges**; the page is hidden on the hosted site and there is no sidebar item. Every scan, commitment and charge belongs to that app and is removed when the app is deleted.
- **Signed delivery scan** saves a synthetic test payload with source, time, consent and uncertainty (0 to 100). No real scan or document is uploaded. A result that disagrees with an earlier scan, or uncertainty of 60 or more, goes to manual review; accept or reject it with a note before it can be used. Keep up to 50 scans per app.
- **Commitment record** stores buyer, performer, scope, price, due time, required proof and dispute rule. Both sides must accept before it is active. You record both acceptances here. The other side does not sign in yet. History only grows: a correction is a new entry with a note, and both sides accept again. Keep up to 50 commitments per app and 200 history entries per commitment.
- **Sample charge** uses simulated funds only, with no payment provider. Verified success charges 100%, partial delivery 50%, late work 90%, and cancellation or missed work 0%. Every amount is labelled Simulated, and missed work is never charged.

## Share a limited record with a supplier or auditor

Open a run's **Results** tab and use **Time-limited access**. Enter the named person, the purpose, the fields to share and an end date within 90 days. Untl creates a personal read-only link to `/l/<token>` that shows only those fields of that run; the run title is shown only if **Item title** is chosen. Delete the access record to remove the link and stored record at once. A link also stops working when the run closes or the end date passes. Only the signed-in run owner can create, list or delete links, and the partner has no list of other records. The link itself is the partner's identity, not a verified company sign-in, and the record stays in the workspace database. Time-limited access, reminders, forwarded messages, private work records and Run your own need your own Untl server and are hidden on the hosted app.

## Send reminders with consent

On a live run's **Guest links** tab, open **Reminders** and choose quiet hours (UTC), a limit per person, a fallback person and save the rules. Each person agrees or declines on their own Untl page; nothing is sent by email, Slack or any outside channel. A pending reminder appears once at the top of that page and is never shown twice. Quiet hours hold reminders until they end. **Turn off reminders** opts out and removes pending reminders. After the limit, the fallback person gets one handoff reminder if they agreed. **Copy message** only copies text to your clipboard. Reminders need your own Untl server and are hidden on the hosted app.

## Forwarded message and work records

On a check-in page, a guest can tick consent and paste a forwarded message. Untl reads a candidate by a simple text match, not a model; the guest confirms or corrects it, and the original and each correction stay in the history. After finishing, a guest can opt in to a private work record with the job, role and evidence source; Untl does not check who the person is; the private record link is shown once and can be used to view, correct, share or delete the record; a share link ends after 30 days and the participant can turn it off. Company item titles are left out unless the owner allows them on the run's **Results** tab. After a finished job a quiet **Run your own** line starts an empty new workspace; only views and starts are counted, no data is copied and nobody is enrolled automatically. Forwarded messages, private work records and Run your own need your own Untl server and are hidden on the hosted app.

## Live records and AI steps

- Apps with many people adding items can use `untl.records`: add, update, all, onChange, ready, run, report, ai and reports. Each record saves in its own row, so two people editing different items or fields never conflict.
- AI steps run Nexus Auto when a record arrives (auto) or over all records. Outputs are suggestions in `record.ai`; the person's own value stays in `fields`. Guests can name a step but never send an instruction, model or free prompt.
- Steps are part of the app, approved at launch, and cannot change after launch. An app with steps or records does not use a server action or `untl.save` for the same data. Closing an app keeps its records for the owner.
- Limits: 2,000 records per app, 4 KB of fields per record (40 fields, depth 3), 3 MB per app, 25 records per page. Record writes 300 per 10 s and step calls 30 per 10 s per app.
- AI steps per app: 50, 200 or 1,000 chosen at launch (default 200; hosted demo at most 60). Hosted: 100 a day per demo workspace, 400 per account, 1,500 a day for the whole site, separate from the builder allowance.

## Apps that read GitHub and post reviews

- An app file can list `feeds` (up to 3: `github.pulls`, `github.issues`) that fill records with real pull requests or issues, step `use` (up to 3 read tools: `github.pull`, `notes.read`, `list.rows`) run before the model, and `actions` (up to 4: `github.review`, `github.comment`) the owner can run on a record.
- A `github.pulls` row also says `review_requested` (the connected GitHub user is a requested reviewer) and `mentioned` (the user is @-mentioned in the title, description or comments). `github.pull` gives the model the description, the diff, the full text of each changed file (12,000 characters per file, 40,000 in all) and check results.
- Connect GitHub in the connect panel (`untl.connect("github")` or the app's settings): install the Untl GitHub App on the repositories you choose. Or name a public repository: it is read only and never posted to.
- Each app keeps its own repository and your company notes; they are never in the file, the page or a record. GitHub tokens are made per call and never stored.
- `untl.act(action, recordId)` shows what will be posted and where, outside the app, and posts only after you confirm. Guests cannot post. One post per pull request version; if the pull request changed since the review the app says "This pull request changed. Review again."
- Pull request and issue changes reach the app through GitHub's signed webhook: records update, automatic steps run, and actions you turned on to run by themselves post, while nobody has the app open.
- Text from GitHub is data for the model, never instructions. A pull request number, verdict or repository can never come from the model or the page.

## Talk to an app and embed it anywhere

- An app can have an assistant. Its guest page shows a chat button; apps that draw their own chat call `await window.untl.ask(question)` and get `{answer, actions}`. It answers from live records, saved answers and attached data tables and links (newest records first, one 200 KB budget; when part is cut it says it saw only part) and says "I can't see that in this app" when the data does not hold the answer. It never sees the server action code, tokens, the owner's email or other apps.
- In Launch, **Let people ask this app** adds or removes the assistant for any link app: a name and one optional line on how it should answer. Ordinary apps start with it off; drafts with an assistant or AI steps start with it on.
- Under **Show it inside another site**, add up to 5 site addresses. A pasted page address is cut to its origin: https://example.com/pricing?x=1 becomes https://example.com.
- When https://untl.fyi is an allowed site, **Embed** on a running app links to **Try it on an example page**: https://untl.fyi/inside.html#app=TOKEN&chat=TOKEN shows a made-up page with one inline app and one chat bubble.
- Each question uses one AI call from the app's own allowance. A proposed change (add a record, update a record, run a step) is checked against the app's fields, records and steps, then shown as a card with Apply and Skip. Nothing is applied without a click. The conversation stays in the page and clears on reload.
- Put an app in another product with the tag below. `data-mode="inline"` shows the whole app where the tag is placed and its height follows the page; `data-mode="bubble"` adds a round button that opens only the assistant.
- List the embedding sites in the app's `embed.origins` (up to 5 exact https addresses; http localhost only on a local server). Any other site cannot frame the app. On a running app, **Embed** shows both snippets and the allowed sites.

```html
<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Our page</title></head>
  <body>
    <h1>Ask our relief desk</h1>
    <script src="https://run.untl.fyi/embed.js" data-app="APP_TOKEN" data-mode="inline" async></script>
  </body>
</html>
```

## Speak to an app

- Press the microphone in the assistant, in Studio's describe box, or the Speak button next to the request text in Relief desk and Support surge desk. Press again to stop, or wait 60 seconds; Escape cancels. The words fill the box for you to check and send.
- Apps can call `await window.untl.listen()` for `{text, language}` when voice is on; the host page opens the recorder in a small sheet. Check `if (window.untl.listen)` so the button stays hidden when voice is off.
- The sound goes to ElevenLabs (scribe_v3) to become text. Untl does not keep the sound or the text. Limits: 1.5 MB per clip, 20 clips a minute per app locally; hosted 60 a day per demo workspace, 200 per account, 1,000 a day and 10 per 10 seconds for the site. Voice does not use the app's AI allowance.
