# Untl for coding agents

Claude Code, Cursor and scripts can create, score, retire and restart stand-ins through one client. It runs on Node 22 or later with no npm install. The agent does the work. Untl owns the slot, run history, score and stopping rules.

Issue an agent token in Studio and make it available to your client process as `UNTL_AGENT_TOKEN` using your secret manager. Keep the token out of prompts, JSON files, command arguments and version control. For an operator other than `https://app.untl.fyi`, set `UNTL_OPERATOR_URL` to its trusted HTTPS origin. Only loopback addresses may use HTTP. Redirects are refused.

## CLI

Run from the repository root. Each command accepts one JSON object or `-` for stdin. Success prints the operator's JSON. Errors go to stderr with a nonzero exit code.

```sh
node agent/untl.mjs list

node -p 'JSON.stringify({name:"Review cover",gap:"Review changes while the usual service is down",slot:"code-review",deadline:Date.now()+3600000,goal:5})' |
  node agent/untl.mjs create -

# Use the ID returned by create. Supply one real observation as JSON on stdin.
node agent/untl.mjs record - < observation.json
node agent/untl.mjs events '{"id":"REPLACE_WITH_ID"}'
node agent/untl.mjs retire '{"id":"REPLACE_WITH_ID"}'
node -p 'JSON.stringify({id:"REPLACE_WITH_ID",deadline:Date.now()+3600000})' |
  node agent/untl.mjs restart -
```

- One active stand-in can occupy a slot. Deadlines use Unix milliseconds within the next year. A goal of zero disables the run limit.
- An observation needs `id`, a stable `eventId`, `summary`, `outcome`, `costMicros`, `inputTokens` and `outputTokens`. Supply measured counts and cost in millionths of a dollar. Include the boolean `matched` only when you compared the output against a reference. Retry the same run with the same event ID.
- Restart creates a new revision with a new ID. The old ID still identifies the previous history.

## Claude Code

With the token available to Claude Code, follow the [stdio setup](https://code.claude.com/docs/en/mcp) from the repository root.

```sh
claude mcp add --transport stdio untl -- node "$PWD/agent/untl.mjs" mcp
```

## Cursor

In the [MCP settings](https://cursor.com/docs/context/mcp), add this entry to your user configuration. Replace the absolute path. The token reference reads the environment of the editor process.

```json
{
  "mcpServers": {
    "untl": {
      "command": "node",
      "args": ["/absolute/path/to/untl/agent/untl.mjs", "mcp"],
      "env": { "UNTL_AGENT_TOKEN": "${env:UNTL_AGENT_TOKEN}" }
    }
  }
}
```

Ask the agent to call `untl_list`, then `untl_create` for a free slot, `untl_record` once per observed run and `untl_events` to inspect results. Use `untl_retire` to stop early and `untl_restart` to start a new revision.

Run `node --test agent/untl.test.mjs` to check the [stdio protocol](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio) and HTTP contract offline. This check uses a fake HTTP transport.

## Coordinate workers with an inbox

For overlapping workers, start the MCP server with `node agent/untl.mjs mcp --inbox`. This adds four tools to the original six. The CLI always exposes all ten commands. An inbox is separate for each stand-in revision.

1. The coordinator calls `untl_enqueue` with `id`, a stable `eventId` such as a pull request number plus head SHA, and a short `instruction`. Repeating the same instruction returns the existing item. A different instruction for that ID conflicts. Never put a credential in the instruction.
2. A worker reads `untl_inbox` with the stand-in ID. Items report `ready`, `claimed`, `completed` or `cancelled`. The list records the latest worker and attempt count. The worker label is descriptive. The bearer credential authorizes the request.
3. Before starting work, call `untl_claim` with `id`, `eventId` and `worker`. Only a successful response grants an attempt. Use the returned `claimId` privately and check `expiresAt`. A claim lasts at most two minutes and ends no later than the stand-in deadline. A live claim reserves a run against the goal.
4. Call `untl_complete` with the fields from `untl_record` plus `claimId`. Retry a lost acknowledgment with the same ID and the same outcome. The first completion counts once. An expired or superseded attempt cannot submit a new outcome. Unqueued jobs can continue to use `untl_record` directly.

For a command-line worker, supply the stand-in ID in `STANDIN`. The example queues a read-only check. Give each independent input its own stable event ID.

```sh
node -p 'JSON.stringify({id:process.env.STANDIN,eventId:"pr-4-fe2534d",instruction:"Check patch whitespace"})' |
  node agent/untl.mjs enqueue -
node -p 'JSON.stringify({id:process.env.STANDIN})' | node agent/untl.mjs inbox -
```

The HTTP endpoints all sit under `/api/standins/{id}`. Use GET and POST on `/inbox`, POST on `/claim`, and POST on `/complete`. The last endpoint expects `{"claimId":"…","event":{…}}`. The CLI and MCP flatten that envelope. Use standard input to keep claim IDs out of command history.

### Recovery and external effects

A timeout only releases the right to record a result. It does not stop an external process that was already running. For repeated attempts, check the target service for an existing receipt before doing work. Pass the original event ID to any downstream service that supports idempotency. If the earlier effect is uncertain, stop for human review. A claim gives no additional permission to post, pay or modify a third-party system.

The inbox is pull-based. Agents decide when to fetch work. Handback, a deadline or a reached goal cancels unfinished entries. A restart creates a new, empty inbox with a separate run history. The original revision remains readable.
