# Agents and stand-ins

## Cover a gap with a stand-in

Open **Stand-ins** to reserve a slot for a temporary job. Record the gap, deadline and optional run limit. Give your [CLI or MCP client](../agent/README.md) a short-lived token under **Connect an agent**. The agent does the work, then submits the result with a stable event ID. Duplicate delivery counts once. A stand-in retires on the goal, the deadline or manual handback. Restarting creates a new scorecard and keeps earlier revisions.

When multiple agents share a job, use the [inbox](../agent/README.md#coordinate-workers-with-an-inbox) to claim each input before execution. A replacement can claim it when the first attempt expires. Check the downstream service for earlier side effects before retrying.

The account can have one active stand-in per slot. The slot is a name, not permission to write to a third-party system. Vendor recovery signals, direct GitHub checks and subscription changes require separate integrations. Only report comparison results when an independent reference exists.

**Signed webhooks and recovery.** On an active stand-in, **Signed webhook** creates one receiver scoped to that stand-in and shows its secret once. Untl checks `X-Untl-Signature: sha256=<hex HMAC-SHA256(secret, raw body)>` in constant time and refuses timestamps more than ten minutes from server time. An event type outside the accepted list is refused with a clear reason; a redelivered event ID adds no second job; `stop: true` closes the stand-in as a business event. For a `github` slot, **Vendor recovery watch** reads the public GitHub status page on the server (5 s timeout, 64 KB cap). Two healthy readings in a row stop the stand-in and keep the evidence; a bad reading resets the streak; manual handback always works.

**Handback receipt.** Handing back by hand drains queued work, fences active claims, leaves one receipt with the counts and refuses late writes. Restarting creates a new revision and keeps the receipt on the old one.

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

The packaged skill in [agent/skills/untl/SKILL.md](../agent/skills/untl/SKILL.md) teaches an agent when to make an Untl app, how to write a request and three worked examples. Copy that folder into your agent's skills directory. See [agent/README.md](../agent/README.md) for stand-ins, the inbox, Cursor setup and the full CLI and MCP contract.
