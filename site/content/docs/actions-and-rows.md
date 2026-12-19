# Actions and row scoping

Two checks apply to every app, and both run on the server:

- **Who may run an action** says who can call each write (this page, part 1).
- **Which rows a person may see or change** is the app's one row rule (this page, part 2).

An action run by a signed-in person sees and changes only that person's rows under the app's row rule. The owner and builders from Studio see every row.

## Part 1: Named actions

Every write an app makes goes through a named action. An action is one of the app's server functions (`functions` in `src/untl.json` or the app file), with a plain label, the tables it may change, who may run it, and an optional confirm step and required reason. Generated code has no other way to change rows: the page reads with `useTable` and writes only with `call()`.

### Declaring an action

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
| --- | --- | --- |
| `code` | `function (input, db, ctx) { ... }`, run in QuickJS on the server | required |
| `label` | What a person reads in the activity log, up to 80 characters | none |
| `writes` | The tables this action may insert, update or delete. Any other table is refused with 403. | every table (today's rule) |
| `who` | `"anyone"`, or a list of `owner`, `builder`, `viewer`, `user`, `guest` | see below |
| `confirm` | A question the page asks first. The call must carry `confirmed: true`. | none |
| `reason` | `true`: the call must carry a reason. It is logged. | false |
| `ownerOnly` | Older form of `who`. Not allowed together with `who`. | false |

Callers:

| Role | Who it is |
| --- | --- |
| `owner` | The workspace owner, from Studio. The owner may run every action. |
| `builder`, `viewer` | Workspace members, from Studio. Viewers are refused every write route before the action runs. |
| `user` | An end user signed in on the app's own domain, by email code (local and hosted). |
| `guest` | Anyone with the share link. No identity. |

An action with no `who` keeps today's rule, so no existing app changes: `ownerOnly: true` allows Studio sessions and refuses link guests and end users; otherwise anyone who can open the app may run it.

### What the function sees

`ctx` is built by the server from the caller it resolved and is frozen:

```js
ctx.user.email   // "ana@example.com", or null for a link guest
ctx.user.role    // "owner" | "builder" | "viewer" | "user" | "guest"
ctx.app.id       // this app
ctx.action       // this action's name
ctx.reason       // the reason sent with the call, or null
```

A request body can never set it: the action routes accept only `input`, `reason` and `confirmed`, and a `user` field inside `input` is just input.

### Calling an action

From a generated page: `await call("mark_risk", {id}, {reason: "Late invoices", confirmed: true})`.

| Route | Caller |
| --- | --- |
| `POST /api/apps/{id}/fn/{name}` | Studio session: owner, builder (viewers get 403 from the role policy) |
| `POST /api/share/{token}/fn/{name}` | Link guest |
| `POST /api/site/fn/{name}` (own domain, local and hosted) | Signed-in end user |
| Runtime control op `fn` | The operator, with the Studio caller it resolved |

Body: `{"input": {...}, "reason": "...", "confirmed": true}`; `reason` and `confirmed` only when the action asks for them. Order of checks: unknown action (400), caller not allowed (403), missing reason or confirm (400), input rules, then the function. A write to an undeclared table is refused (403) and the whole call is undone, even if the function catches the error.

### Activity log

Every call of a declared action appends one entry, whether it succeeded, failed or was refused:

```json
{"n": 12, "at": 1800000000000, "app": "...", "action": "mark_risk", "label": "Mark churn risk",
 "caller": "ana@example.com", "role": "user", "reason": "Late invoices",
 "changes": [{"op": "update", "table": "accounts", "object": null, "id": "r4",
              "before": {"risk": null}, "after": {"risk": true}}],
 "ok": true}
```

- `caller` is the email, `link guest`, or the role when Studio has no email.
- `changes` lists inserts (`after`), updates (only changed fields, `before` and `after`) and deletes (`before`). At most 20 changes per entry (`more` counts the rest); text values are cut at 200 characters.
- A failed or refused call has `ok: false`, `error`, and no changes: its writes were undone.

Read it: `GET /api/apps/{id}/activity` (newest first, 100 entries). Owners, builders and viewers of the workspace may read; link guests and end users have no route to it, and another workspace gets 404.

Storage: on a local server, `app_activity` and `app_activity_refs` in SQLite, written in the same transaction as the rows (a failed call rolls back its rows in a savepoint, then writes its entry). On the hosted service, DynamoDB entries `actmeta:<app>` and `act:<app>:<n>` (kept a year) in the same transaction as the rows.

### Action history per record

`GET /api/map/objects/{object}/{record}/history` returns every action, in any app of the workspace, that changed one record of a shared map object, newest first. Records of an app's own tables are in that app's activity log only.

### Where it is enforced

| Path | Role check | Declared tables | Audit |
| --- | --- | --- | --- |
| Local Studio, share link and own domain (`src/tables.rs` `owner_fn`, `guest_fn`, `person_call`, all through `audited_call` and `call_action`) | `actions::check_caller` | `actions::check_write` in `action_write`, per db call | `actions::append` |
| Hosted (`runtime/tables.js` `callFunction`, `runtime/dynamo.js` and `runtime/local.js` `tableFn`) | `callerAllowed` | `Engine.guard` per db call, and a row diff after the run | `auditEntry`, `activityItems` |

Routes that write app rows: only the action routes above. Other writers are server code, not generated code: the demo seed, live records and assignments, and connector hands.

## Part 2: Per-person row scoping

The owner sets one rule per app, written as one sentence:

- "Each person sees rows where `<field>` matches their email."
- "Each person sees rows where `<field>` matches their email domain."
- "Each person sees rows where `<field>` matches their company from the CRM contact."
- "Each person sees rows where `<field>` matches a list you assign."
- "Everyone sees all rows."

The server applies the rule to every read and every write of a signed-in outside person (own-domain sign-in). An app with no rule shows outside people no rows: only the owner sees them. A share link has no person, so it keeps today's behaviour (everyone with the link sees all rows) until a rule that matches people is set; then the link sees no rows.

| Rule | What a signed-in person sees |
| --- | --- |
| No rule | No rows. Only the owner sees them. |
| Match on email | Rows where the field equals the person's email, ignoring case. |
| Match on email domain | Rows where the field equals their domain, or holds an email on that domain. |
| Match on company from a CRM contact | Rows for the company of the CRM contact whose email is the person's email. |
| Match on a list you assign | Rows where the field equals one of the values you assigned to that email. |
| Everyone | All rows. Setting this rule needs a confirm. |

### Reading and writing through the rule

- **Reads.** `GET /api/site/tables/{name}` returns only the rows that person may see. A function's `db.get` returns null for another person's row.
- **Updates and deletes.** An update or delete of another person's row answers 404 and changes nothing.
- **Inserts.** A person can only add rows that belong to them. A row for someone else is refused with 403 (`You can only add rows that belong to you.`). An empty match field becomes the person's own email.
- **Updates.** A change that would move a row out of the person's scope is refused with 403 (`You can only change rows so they stay yours.`).
- **View as.** `POST /api/apps/{id}/view-as` with `{"email": "ana@acme.test"}` returns exactly the tables and rows that person would get.
- **Publish check.** Publishing to outside people is blocked while the row rule would show every row of a sensitive shared object, unless the owner confirms (`confirmExposure: true` on the site change).

Set the rule with `POST /api/apps/{id}/rows`:

```json
{ "rule": { "kind": "match", "field": "email", "by": "email" } }
```

`by` is `email`, `domain`, `company` or `list`. For `company`, `contacts` names the map object and fields to look up (default object `contact`, fields `email` and `company`). For `list`, `assign` maps each email to the values it sees. `{"rule": {"kind": "all", "confirm": true}}` sets everyone-sees-all. `{"rule": null}` clears the rule. The reply includes `sentence`, the rule in plain words, and a `check` that says whether publishing is blocked.
