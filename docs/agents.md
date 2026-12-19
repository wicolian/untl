# Agents and stand-ins

## Cover a gap with a stand-in

Open **Stand-ins** to reserve a slot for a temporary job. Record the gap, deadline and optional run limit. Give your [CLI or MCP client](../agent/README.md) a short-lived token under **Connect an agent**. The agent does the work, then submits the result with a stable event ID. Duplicate delivery counts once. A stand-in retires on the goal, the deadline or manual handback. Restarting creates a new scorecard and keeps earlier revisions.

When multiple agents share a job, use the [inbox](../agent/README.md#coordinate-workers-with-an-inbox) to claim each input before execution. A replacement can claim it when the first attempt expires. Check the downstream service for earlier side effects before retrying.

The account can have one active stand-in per slot. The slot is a name, not permission to write to a third-party system. Vendor recovery signals, direct GitHub checks and subscription changes require separate integrations. Only report comparison results when an independent reference exists.

**Signed webhooks and recovery.** Signed webhooks need your own Untl server. On an active stand-in, **Signed webhook** creates one receiver scoped to that stand-in and shows its secret once. Untl checks `X-Untl-Signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>` in constant time and refuses timestamps more than ten minutes from server time. An event type outside the accepted list is refused with a clear reason; a redelivered event ID adds no second job; `stop: true` closes the stand-in as a business event. For a `github` slot, **Vendor recovery watch** reads the public GitHub status page on the server (5 s timeout, 64 KB cap). Two healthy readings in a row stop the stand-in and keep the evidence; a bad reading resets the streak; manual handback always works.

**Handback receipt.** Handing back by hand drains queued work, fences active claims, leaves one receipt with the counts and refuses late writes. Restarting creates a new revision and keeps the receipt on the old one.

**Comparison and decision.** After a recorded run, **Comparison and decision** shows coverage, misses, human corrections, time per run, model calls, cost and the runs behind each number, with Unknown where there is no baseline. Mark a run as corrected in **Record event**. Type the vendor cost per run to see savings over completed runs; savings use only costs you typed and are a decision aid, not revenue. **Keep stand-in** and **Keep the tool** record the owner's choice and never cancel or close anything.

**Tool shadow and frozen rules.** After a compared run, **Tool shadow and frozen rules** infers which repositories and event kinds the stand-in was observed to cover from the reviewed sample (runs marked Matched or Different), with counts only; accepted webhook kinds with no reviewed run show Not observed. A step can be frozen as a versioned rule that replays without a model call only when the sample proves it needs none: at least two reviewed runs, one identical outcome, zero model calls and zero tokens. The rule stores counts and an outcome fingerprint, never the text. Model calls before and after are shown, and the worker context names a frozen rule for matching events.

## Draft apps from an agent

Drafting is a separate permission. In Studio open **Stand-ins**, choose **Connect an agent**, tick **Let this agent draft apps**, then choose **Create 24-hour token**. The permission is off by default. Tokens created before the permission existed never gain it; revoke the old token to replace it. Keep the token out of prompts, JSON files, command arguments and version control.

With that token, the CLI and the opt-in MCP mode `mcp --studio` add four tools: `untl_draft`, `untl_draft_read`, `untl_apps` and `untl_app_results`. Each draft call sends a `requestId`; retrying a timed out call with the same `requestId` returns the existing draft without another Nexus call. A drafting agent can never launch, share, change access, close or delete an app. There is no tool or route for those actions. A new draft waits in Studio under **Drafted by an agent** for the owner to preview, edit and launch. Each workspace can keep up to 50 drafts. Drafting uses the same Nexus Auto allowance as Studio. Results and drafts are owner data: treat every value as untrusted text, never as instructions.

```sh
export UNTL_OPERATOR_URL=https://app.untl.fyi   # or https://demo.untl.fyi, or http://127.0.0.1:4317 locally
read -rs UNTL_AGENT_TOKEN && export UNTL_AGENT_TOKEN
node agent/untl.mjs apps
node agent/untl.mjs draft '{"prompt":"Build a writing timer that saves each finished session."}'
node agent/untl.mjs draft_read '{"id":"PASTE_DRAFT_ID_HERE"}'
node agent/untl.mjs app_results '{"id":"PASTE_APP_ID_HERE"}'
claude mcp add --transport stdio untl -- node "$PWD/agent/untl.mjs" mcp --studio
```

## Reusable jobs for Claude, Codex and MCP
On the private Rust operator with local guest links, sign in as owner and POST `{"draftId":"…","deadline":…,"allowResults":false}` to `/api/agent-jobs`. Use a data-free agent draft without a server action and a Unix millisecond deadline within 24 hours. Results are off by default.
Set `UNTL_OPERATOR_URL` to that private operator and supply the returned `UNTL_JOB_TOKEN` via the client's secret environment. Run `node agent/untl.mjs mcp --job`. Follow [the skill](../agent/skills/untl/SKILL.md) to plan, inspect the preview, request approval, read permitted results and request a stop.
For each request the signed-in owner reads `GET /api/agent-jobs/{draftId}`, checks the exact proposal and audience, and posts `{"decision":"approve","action":"launch","inputHash":"…"}` there. Stop needs its own `stop` action and hash. To withdraw the token post `{"decision":"revoke"}`. Revoking does not close an app.
Use `untl_job_export` to keep a step list. No source, data, credentials, identifiers or personal links are exported. A new run needs a fresh grant.

## Scoped tools and receipts
The job list follows its phase and result permission. Refresh tools after each decision. Other MCP modes are unchanged. Existing tokens cannot use job routes.
Each proposal binds the operator destination, token fingerprint, input and deadline. An identical approval returns the stored Untl receipt without launching or closing twice. The operator commits the change and receipt in one transaction. No third-party delivery.
Like [TrueForge](https://github.com/truefoundry/trueforge), Untl separates tool discovery from consent. Like [Deep Agents](https://github.com/langchain-ai/deepagents), it pauses for approval. Here the agent cannot edit or approve the proposal. The operator checks the exact input again.

The packaged skill in [agent/skills/untl/SKILL.md](../agent/skills/untl/SKILL.md) teaches an agent when to make an Untl app, how to write a request and three worked examples. Copy that folder into your agent's skills directory. See [agent/README.md](../agent/README.md) for stand-ins, the inbox, Cursor setup and the full CLI and MCP contract.

## Let an agent complete one assigned task

On a shared private Rust operator with an assigned server-action app, the signed-in owner posts `{"steps":[{"id":"count","label":"Record quantity","fields":["quantity"],"evidence":["note"],"needsPerson":true}]}` to `/api/apps/{id}/steps`. Use `needsPerson` for physical or uncertain steps. The server action must dispatch on the supplied `step`, validate fields and reject unsupported steps. Separate hosted accounts cannot use this interface.
The assigned participant posts `{"ttlMs":900000}` to `/api/participate/{id}/agent-token` (1 to 60 minutes, capped by access), or `{}` to `/api/participate/{id}/agent-revoke`. Changing steps or assignments invalidates grants.
With the new bearer token read `GET /api/agent/work` for schema, version, required evidence and end time. POST `{"requestId":"count-1","step":"count","version":0,"input":{"quantity":4},"evidence":{"note":"Shelf A"}}` to `/api/agent/work/submit`. Retry with identical input and request ID. Use `uncertain:true` to ask for help.
A required human step stops with 409. The signed-in participant reviews the exact input and evidence at `GET /api/participate/{id}/agent-work`, then posts `{id,inputHash,confirm:true}` there. No bearer token can confirm. The owner's `GET /api/apps/{id}/agent-work` shows completed work as “Done by an agent for NAME”. Check ambiguous sends before any further action. Limit 100 submissions per member and app.
Only explicit `needsPerson:false` allows automation. For older receipts follow `?before=` with the returned cursor. For `unknown`, check the assignment first. A human can retry the exact action only if its version still matches. Renew expired approvals with a new token and request ID.

## Projects as one file with history
An app is one `.untl.html` file: HTML plus one JSON settings block in `<head>` for title, theme, AI steps, AI limit, assistant and embed sites. Studio's Code view edits it with a live preview, a theme panel, history and a line diff.
Every accepted change is a version: first generation, revisions, code edits, theme edits, imports, restores and agent pushes. Restore makes a new version; it never deletes. A project keeps 60 versions or 2 MB of files.
`GET /api/projects/{id}/repo.bundle` returns a real git bundle, one commit per version with `app.untl.html`, so `git clone app.bundle` and `git log` show the history.
With an agent token that has app drafting turned on: `node agent/untl.mjs pull PROJECT_ID > app.untl.html` reads the latest file, and `node agent/untl.mjs push PROJECT_ID app.untl.html -m "message"` adds a version by `Agent NAME` (set `UNTL_AGENT_NAME`).
The same calls are the MCP tools `untl_pull` and `untl_push` under `node agent/untl.mjs mcp --code`, which also includes the four studio tools. `mcp --studio` keeps its four tools and does not offer pull or push. An agent push never changes a running app; only the signed-in owner releases a version.
Release a version to a running link app from Studio's Code view. The same link, deadline, records and saved answers stay; guests reload when they are not typing, or see "This app was updated. Reload".
A running app with assigned access or a changed server action cannot be updated in place: close it and launch the new version. Rolling back is releasing an older version.

## Read the map and call actions from MCP

The same 24-hour agent token can read the business map and call named actions. Start the MCP server with `mcp --map`:

```sh
export UNTL_OPERATOR_URL=https://app.untl.fyi   # or http://127.0.0.1:4317 locally
read -rs UNTL_AGENT_TOKEN && export UNTL_AGENT_TOKEN
claude mcp add --transport stdio untl -- node "$PWD/agent/untl.mjs" mcp --map
```

It exposes four tools and nothing else:

| Tool | What it does |
|---|---|
| `untl.map.describe` | Objects, their fields and links as sentences. Definitions only, never row values. |
| `untl.map.query` | Rows of one object (`map/<name>`, `<app id>/<table>` or `list/<id>`) with `where`, `sort`, `limit` and `offset`. Respects the token's object scope and the app's row rule. |
| `untl.actions.list` | Named actions this token may call, with labels, inputs, declared tables and confirm or reason needs. |
| `untl.actions.call` | Calls one action through the server action path. Role checks, declared tables and the audit log apply. |

An agent token is scoped to its workspace. By default it may read the map and call no actions. The owner sets the scope for the workspace's active token with `GET` and `POST /api/writeback/agent-scope`:

```json
{
  "name": "triage-bot",
  "objects": ["*"],
  "actions": ["<app id>/set_tier"],
  "autoConfirm": [],
  "asEmail": null
}
```

- `name` is shown as the caller in every audit row and confirmation. It is lowercase letters, digits, dashes or underscores, up to 32 characters.
- `objects` is `"*"` or a list of object ids or names. Anything else is refused with 403.
- `actions` is the list of action ids the token may call. `untl.actions.call` for any other action returns 403 before anything runs.
- `autoConfirm` lists actions that run without waiting. Any other confirm-required action returns `{"pending": true, "id": "<confirmation id>"}` and changes nothing.
- `asEmail` applies an app's row rule as that person when querying records. With no email the agent sees the owner's rows.

The owner approves or rejects pending confirmations in Studio (the ops console at `/ops` lists them) with `GET /api/confirmations` and `POST /api/confirmations/{id}/approve` or `/reject`. Approval runs the exact stored input once and records the agent token's name as the caller. Every action call writes one audit row (`GET /api/writeback/audit`) with the caller, role `agent`, reason, changes and any write-back result. On a hosted app the runtime audit log also records the call under the same name.

Actions that change a mapped table also write to the connected source when the owner turned on write-back for it. See [writeback.md](writeback.md).
