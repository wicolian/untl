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
