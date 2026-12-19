# Write-back to source systems and the ops console

A named action changes rows in the map. Write-back also writes the changed row to the source system it came from. It is off by default for every connection. The owner turns it on per connection with rules that name which map object maps to which source table or record.

## Turn it on per connection

Write-back rules live beside the connection, never inside an app file. Saving rules needs a connected source: `PUT /api/writeback/rules/{source}` with `{"enabled": true, "rules": [...]}` returns 400 when that source is not connected. `GET /api/writeback/rules` shows every source with `enabled`, `rules` and `connected`. Turning write-back off keeps the rules but writes nothing.

### Postgres

```json
{
  "enabled": true,
  "rules": [
    {
      "object": "accounts",
      "table": "public.accounts",
      "key": "id",
      "keyColumn": "id",
      "columns": {"name": "name", "tier": "tier"}
    }
  ]
}
```

- `object` is the map object name (or an app's own table name when it has no `object`).
- `table` is the declared table, `name` or `schema.name`, lowercase letters, digits or `_`.
- `key` is the map column that holds the row key, or `id` for the map row id. `keyColumn` defaults to `key`.
- `columns` maps changed map columns to database columns.
- An update runs one parameterised statement: `UPDATE "schema"."table" SET "col" = $1 ... WHERE "keyColumn" = $n`. Values, including the key, are always `$n` parameters and never placed in SQL. Identifiers are validated before they reach SQL.
- The job fails unless the statement reports exactly one row changed. An insert runs a parameterised `INSERT`. Delete write-back is not supported; the job records why.

The connection uses the stored Postgres connection (`hand_connectors` kind `postgres`). It needs UPDATE (and INSERT for new rows) on the declared tables only.

### Jira

```json
{
  "enabled": true,
  "rules": [
    {
      "object": "tickets",
      "issue": "key",
      "transition": {"field": "status"},
      "fields": {"summary": "summary", "priority": "priority"}
    }
  ]
}
```

- `issue` is the map column holding the issue key (`KEY-123`).
- When the `transition.field` column changes, the action moves the issue to the new value with the existing Jira transition call (matching transition or target status name).
- Every changed column in `fields` sets that Jira field with `PUT /rest/api/3/issue/{key}`.
- Uses the stored Jira connection (`hand_connectors` kind `jira`). Delete write-back is not supported.

### HubSpot

```json
{
  "enabled": true,
  "rules": [
    {
      "object": "deals",
      "kind": "deal",
      "id": "hs_id",
      "properties": {"stage": "dealstage"}
    }
  ]
}
```

- `kind` is `deal` or `contact`. `id` is the map column holding the HubSpot record id.
- A changed column in `properties` updates that HubSpot property with `PATCH /crm/v3/objects/{kind}/{id}`.
- This rule needs a HubSpot connection (`hand_connectors` kind `hubspot`, or `crm`, with a `token`). If none exists, turning the rule on returns 400 and a job records "HubSpot is not connected in this workspace." Updates only.

## Jobs, failures and retry

Each source write is a job in `writeback_jobs` with its source, operation, result and attempt count.

- A successful write is `status: done`.
- A failed write is `status: failed` with the error. The map change stays in place. The action or edit response includes `writeback: [{"id": ..., "status": "failed", "error": ..., "retry": true}]`.
- `GET /api/writeback/jobs?status=failed` lists failed jobs. `POST /api/writeback/jobs/{id}/retry` runs the same stored operation again and updates the job.
- The action audit row records every source write and its result in `sourceWrites`, and the retry updates that list.

## Ops console starter

Open `/ops` on the operator while signed in as the workspace owner. The page is [templates/ops-console.html](../templates/ops-console.html) and uses the same owner session.

1. Pick a map table. The list shows its row count and which sources have write-back on for it.
2. Pick a row, change fields, type a reason and tick the confirm box.
3. `POST /api/writeback/ops/edit` validates the fields against the map object's columns, checks unique fields, updates the map store row and writes one audit row (`action: "ops.edit"`, caller, reason, before and after).
4. If enabled rules match the object, the same edit creates and runs write-back jobs and returns their results. With write-back off, the edit lands in the map only and returns `writeback: []`.

The same page lists pending confirmations from agents: approving runs the exact stored input once through the action path and records the agent token's name as the caller.

## Limits

- Write-back runs for actions called through the write-back-aware paths (agent `untl.actions.call`, approved confirmations) and for ops console edits. Guest and site actions keep today's behaviour.
- A failed source write is not rolled back on the map side; retry from the job list after fixing the connection or source.
- No secrets are stored in rules or jobs. Connections stay encrypted in `hand_connectors`.
- Only `object` names, identifiers and column mappings are accepted; unknown keys in a rule are refused.
