# Named actions

Every write an app makes goes through a named action. An action is one of the
app's server functions (`functions` in `src/untl.json` or the app file), with a
plain label, the tables it may change, who may run it, and an optional confirm
step and required reason. Generated code has no other way to change rows: the
page reads with `useTable` and writes only with `call()`.

## Declaring an action

```json
"functions": {
  "mark_risk": {
    "label": "Mark churn risk",
    "writes": ["accounts"],
    "who": ["owner", "builder"],
    "reason": true,
    "confirm": "Mark this account as a churn risk?",
    "code": "function (input, db, ctx) { return db.update('accounts', input.id, {risk: true, by: ctx.user.email}); }"
  }
}
```

| Key | Meaning | Default |
|---|---|---|
| `code` | `function (input, db, ctx) { ... }`, run in QuickJS on the server | required |
| `label` | What a person reads in the activity log, up to 80 characters | none |
| `writes` | The tables this action may insert, update or delete. Any other table is refused with 403. | every table (today's rule) |
| `who` | `"anyone"`, or a list of `owner`, `builder`, `viewer`, `user`, `guest` | see below |
| `confirm` | A question the page asks first. The call must carry `confirmed: true`. | none |
| `reason` | `true`: the call must carry a reason. It is logged. | false |
| `ownerOnly` | Older form of `who`. Not allowed together with `who`. | false |

Callers:

| Role | Who it is |
|---|---|
| `owner` | The workspace owner, from Studio. The owner may run every action. |
| `builder`, `viewer` | Workspace members, from Studio. Viewers are refused every write route before the action runs. |
| `user` | An end user signed in on the app's own domain, by email code (local and hosted). |
| `guest` | Anyone with the share link. No identity. |

An action with no `who` keeps today's rule, so no existing app changes:
`ownerOnly: true` allows Studio sessions (owner and builder, which is who
reaches the Studio route today) and refuses link guests and end users;
otherwise anyone who can open the app may run it.

## What the function sees

`ctx` is built by the server from the caller it resolved and is frozen:

```js
ctx.user.email   // "ana@example.com", or null for a link guest
ctx.user.role    // "owner" | "builder" | "viewer" | "user" | "guest"
ctx.app.id       // this app
ctx.action       // this action's name
ctx.reason       // the reason sent with the call, or null
```

A request body can never set it: the action routes accept only `input`,
`reason` and `confirmed`, and a `user` field inside `input` is just input.

## Calling an action

From a generated page: `await call("mark_risk", {id}, {reason: "Late invoices", confirmed: true})`.

Over HTTP:

| Route | Caller |
|---|---|
| `POST /api/apps/{id}/fn/{name}` | Studio session: owner, builder (viewers get 403 from the role policy) |
| `POST /api/share/{token}/fn/{name}` | Link guest |
| `POST /api/site/fn/{name}` (own domain, local and hosted) | Signed-in end user |
| Runtime control op `fn` | The operator, with the Studio caller it resolved |

Body: `{"input": {...}, "reason": "...", "confirmed": true}`; `reason` and
`confirmed` only when the action asks for them. Order of checks: unknown
action (400), caller not allowed (403), missing reason or confirm (400), input
rules, then the function. A write to an undeclared table is refused (403) and
the whole call is undone, even if the function catches the error.

## Actions and row rules

Who may run an action (this page) and which rows a person may see or change
(`docs/row-scoping.md`) are separate checks, and both apply. An action run by
a signed-in person sees and changes only that person's rows under the app's
row rule; the owner and builders from Studio see every row.

## Activity log

Every call of a declared action appends one entry, whether it succeeded,
failed or was refused:

```json
{"n": 12, "at": 1800000000000, "app": "...", "action": "mark_risk", "label": "Mark churn risk",
 "caller": "ana@example.com", "role": "user", "reason": "Late invoices",
 "changes": [{"op": "update", "table": "accounts", "object": null, "id": "r4",
              "before": {"risk": null}, "after": {"risk": true}}],
 "ok": true}
```

- `caller` is the email, `link guest`, or the role when Studio has no email.
- `changes` lists inserts (`after`), updates (only changed fields, `before` and
  `after`) and deletes (`before`). At most 20 changes per entry (`more` counts
  the rest); text values are cut at 200 characters.
- A failed or refused call has `ok: false`, `error`, and no changes: its writes
  were undone.

Read it: `GET /api/apps/{id}/activity` (newest first, 100 entries). Owners,
builders and viewers of the workspace may read; link guests and end users have
no route to it, and another workspace gets 404.

Storage:

- Local (SQLite): `app_activity(id, app, at, entry)` and
  `app_activity_refs(entry, place, object, record)` for shared records. A
  successful call writes its entry in the same transaction as its rows; a
  failed call rolls back its rows in a savepoint and then writes its entry.
- Hosted (DynamoDB, same key style as app rows): `actmeta:<app>` holds the
  counter, `act:<app>:<n>` one entry (kept a year). A successful call adds both
  to the same transaction as its rows, so rows never change without an entry.
  `srefs:<store>:<object>:<record>` lists the entries that touched a shared
  record (written after the commit, best effort).

## Action history per record

`GET /api/map/objects/{object}/{record}/history` returns every action, in any
app of the workspace, that changed one record of a shared map object, newest
first. Records of an app's own tables are in that app's activity log only.

## Where it is enforced

| Path | Role check | Declared tables | Audit |
|---|---|---|---|
| Local Studio, share link and own domain (`src/tables.rs` `owner_fn`, `guest_fn`, `person_call`, all through `audited_call` and `call_action`) | `actions::check_caller` | `actions::check_write` in `action_write`, per db call | `actions::append` |
| Hosted (`runtime/tables.js` `callFunction`, `runtime/dynamo.js` and `runtime/local.js` `tableFn`) | `callerAllowed` | `Engine.guard` per db call, and a row diff after the run | `auditEntry`, `activityItems` |

Routes that write app rows: only the action routes above. Other writers are
server code, not generated code: the demo seed (`store::seed_object`), live
records and assignments (their own reducers, not tables), and connector hands.


## HTTP actions (outside APIs)

A function can call a connected HTTP API on the server instead of running QuickJS code. It has the same `label`, `writes`, `who`, `confirm` and `reason` keys and an `http` object instead of `code`:

```json
"functions": {
  "fetch_post": { "label": "Fetch post", "who": "anyone", "writes": [], "reason": false, "http": { "endpoint": "call" } }
}
```

The endpoint name comes from the HTTP connector saved in Connections (or from the API card in the build chat). The page passes the endpoint's parameters by name with `call("fetch_post", { id: 1 })`. The secret stays sealed on the server; egress resolves and pins the host, refuses private addresses and redirects to other hosts. See [connect.md](connect.md).

- An action whose endpoint changes something (POST, PUT, PATCH, DELETE) is not open to anonymous link visitors by default, because the owner's secret signs the call: without `who`, a link guest gets 403. Name `"guest"` (or `"anyone"`) in `who` to open it on purpose.
- Hosted Untl does not run HTTP actions yet: published apps there are served by the guest runtime, which cannot reach the sealed connection. On a server with `UNTL_GUEST_ORIGIN` the builder never offers the API card or an `http` function, `POST /api/connections/http/quick` is refused, and launching or releasing an app with an `http` function is refused with one plain sentence before anyone uses it. Self-hosted servers without a guest runtime run them as above.
