# The map store: one shared home for business objects

Status: step 1. A per-workspace switch; new workspaces start with it on when the
server sets `UNTL_SHARED_OBJECTS=on` (the shipped image does). Existing workspaces keep
their switch.

## Why

The Business map promises: connect data once, the map stays, apps come and go, and
deleting an app keeps the data. Today that is not true. `src/map.rs` only reads what
apps declare. Each app keeps its own rows: self-host in SQLite `app_rows` keyed by
the app id, hosted in DynamoDB `row:<app>:<table>:<id>` that is purged 30 days
after the app closes. Two apps with a Customer table hold two copies, and the map
only groups them by a lowercased name.

## Words

- **Map object**: a kind of business thing the workspace owns, for example
  `customer`. It has fields and rows. It belongs to the workspace, never to an app.
- **Binding**: one app table that reads (or reads and writes) a map object instead
  of keeping its own rows. A binding has a mode: `read`, `write` or `none`.
- **Store**: where the rows of all map objects of one workspace live.
- **App table**: a table that keeps its own rows, as today.

## Data model

| Thing | Self-host (SQLite) | Hosted (DynamoDB) |
|---|---|---|
| Switch | `map_store(owner, on, store_id)` | (control plane only) |
| Object | `map_objects(owner, name, columns, created, updated)` | (control plane only) |
| Binding | `map_bindings(app, tbl, owner, object, mode)` | `bindings` on the app item |
| Rows | `app_rows` with app key `map:<owner>`, tbl = object | `srow:<store>:<object>:<id>` |
| Counters | `app_table_meta` row `map:<owner>` | `smeta:<store>`, index `sidx:<store>:<object>` |

`store_id` is 32 random hex characters, made once per workspace. Store rows have no
purge date: they stay when every app is gone. The store keeps the same limits as one
app today (2,000 rows, 3 MB, 8 KB a row).

An object's fields are the union of the columns its bindings declare. Each column
keeps one type: a binding that declares `email` as a number when the object has it
as text is refused. A field that any binding marks `unique` is unique for every app
that writes the object. `required` stays per app, because an app can only fill the
fields it declares. Fields are kept when the last binding goes, so the map still
shows the object.

## How an app file binds a table

One optional key on a table in the settings block:

```json
"tables": {
  "customer": {
    "object": "customer",
    "access": "read",
    "columns": { "name": { "type": "text", "required": true }, "email": { "type": "text" } }
  },
  "invoice": { "columns": { "customer": { "type": "ref", "table": "customer" } } }
}
```

- `object` names the map object. `access` is `read` or `write` (default `write`).
- The table may name only some of the object's fields. That list is the app's view:
  the app and its guests see and change only those fields. Other fields of a row
  stay as they are.
- In step 1 a bound table has no ref columns. An app's own table may point at a
  bound table (`invoice.customer` above). Deleting a shared row that another app
  still points at is allowed; that app then gets null from `db.get`.
- Code does not change: `db.list('customer')` reads the shared rows.

## Who may read and write

- **The owner grants.** A binding row is made when the owner launches or releases an
  app whose file declares it, if no row exists yet. Every launched app has guests (a
  share link or assigned people), so a new binding starts at `none` and the Business
  map shows **Grant access** for it, with one line saying the app's guests will see
  these records. The owner then picks `read` or `write` (never more than the file
  asks), and can change it later. A release that drops `object` from a table deletes
  the binding.
- **A release never raises the owner's level.** The level the owner last set is kept
  per app and object (`map_caps`), apart from the binding. A renamed table, an object
  dropped and added again, or a table moved to another object and back, starts at
  that level, not at the file's ask.
- **Enforced at every call**, not only at launch: a bound table with mode `none`, or
  any bound table while the switch is off, is refused (403). A write through a
  `read` binding is refused: the `db` call throws, and if the function does not
  catch it the call fails and none of its writes are kept.
- **One workspace only.** The store key comes from the app's owner on the server
  side. No request can name a store, so an app of another owner can never reach it.
- **Guests only through apps.** A guest reaches rows only with an app's share token,
  through that app's declared tables and functions, with that app's column view and
  mode. There is no raw store route for guests. `ownerOnly` functions stay owner only.

## Read and write paths

**Self-host.** `tables.rs` resolves each table name to a place before it touches
`app_rows`: an app table goes to `(app id, table)`, a bound table goes to
`(map:<owner>, object)` after the mode check. Unique checks, refs, row ids and
limits all run on the resolved place, so two apps share ids, uniqueness and limits.
One SQLite transaction per function call, as today.

**Hosted.** The control plane sends the app's bindings with deploy and release:
`bindings: { on, tables: { customer: { store, object, mode, unique } } }`. Only the
operator process (IAM) can deploy, release or push bindings, so guests cannot set
them. The runtime checks them against the app's tables and stores them on the app
item; anything that stops fitting refuses those tables (fail closed, never a fall
back to the app's own rows).

Rows of a shared object live in the existing apps table under new key prefixes, keyed
by store and object, never by app:

| Key | Holds | Purge date |
|---|---|---|
| `smeta:<store>:<object>` | next row id, bytes, row count, version | none |
| `sidx:<store>:<object>` | row ids | none |
| `srow:<store>:<object>:<id>` | one row, and the app that wrote it last | none |
| `sowner:<store>` | the workspace that first bound an app to the store | none |

A function call loads the app's own rows (`row:`/`tblidx:`) and the bound objects it
may read, runs, and writes everything in one `TransactWriteItems`. The app's
`tblmeta:<app>` and each touched `smeta:` carry a version check, so a call that read
old rows changes nothing and runs again. That also makes the object-wide unique rule
race free: of two calls that add the same email at once, one commits and the other
re-reads and is refused. A workspace switch change or an owner level change is pushed
to the open hosted apps at once (`op: bindings`). Every binding write checks
`sowner:<store>` in the same transaction, so an app of workspace X can never be bound
to workspace Y's store, whatever the request says. An app never moves to another
store. The pin is the workspace mark: a server with no workspace scope sends none, so
its hosted apps cannot bind map objects (refused with a plain message, never pinned to
an empty mark).

The checks that `sync` runs after a hosted launch or release (one type per field, no
shared values in a field that becomes unique) run first, as a dry run, while the
bindings are worked out. A clash is refused before the runtime is called, so the runtime
never holds a version that this server then rolls back.

The runtime role already has item rights on the whole apps table, so the new key
prefixes need no infrastructure change.

```mermaid
flowchart LR
  subgraph Self-host SQLite
    A1[app_rows app id] --- own1[Own tables]
    M1[app_rows map:owner] --- obj1[Shared object rows]
  end
  subgraph Hosted DynamoDB apps table
    A2[row: and tblidx: app id, purge date] --- own2[Own tables]
    M2[srow: sidx: smeta: store, no purge date] --- obj2[Shared object rows]
  end
```

## Closing or deleting an app

Closing an app, letting it expire, or deleting its project never touches store rows.
The app's own tables behave as today. A new app that binds `customer` later sees
every row.

## Migration and switch

- The switch (`POST /api/map/store`) starts on for a workspace made after the server
  sets `UNTL_SHARED_OBJECTS=on` (the Docker image sets it), and off otherwise. A
  workspace that already has a switch keeps it: an owner turns it on. With it off,
  nothing changes, and an app file that declares `object` cannot launch. People see it as
  "Shared objects" on the Business map: one line under the title, also on an empty map.
- Turning it off keeps every row. Apps that use an object are refused until it is on.
- Existing app tables keep their rows and behaviour. Binding is opt-in per table.
- Turning a table into a binding on release does not move its old rows: they stay
  under the app id, hidden. Copying them into the map is a later step.
- The same switch and grants hold on hosted apps.
- A field can become unique only while no two records share a value in it; a launch or
  release that would make it unique is refused with the field named. An update checks
  only the fields it changes, so older records can still be edited.

## New apps bind, they do not copy

- A Sales POC, Admin console or POC starter opened on a map object that is stored on
  the map binds its records table to that object (`"object": "<name>"`) with the
  object's own field names. The draft reads the map's rows and its writes land there.
  The picked name is matched case-insensitively and by display name: "Deal" finds
  the stored key `deal`, and "Product usage" finds `product_usage`. When the map has
  no stored object under that name but a connected list does, the object is seeded
  from the list's fields and rows once, so the starter binds to it and shows its
  rows. A picked table with no stored object and no list still shapes a copy.
- The builder gets the workspace's map objects (names and fields, never rows) and is
  told to bind a table that holds the same thing instead of declaring a copy.
- Deleting an app never deletes the object's rows.

## Who sees which rows

Each app has one row rule for people outside the workspace. See
[row scoping](../row-scoping.md). It holds on a bound table the same as on an app's
own table.

## The demo workspace

A new demo workspace (and only that) starts with the switch on. Its two draft sample
apps, Support desk and Refunds, both bind `customers` to the `customer` object, and the
owner's grant for each is recorded up front as write. A draft keeps its grant under its
project id; its first launch takes it, on self-hosted and hosted servers alike. The six
sample customers go into the object once. On a self-hosted server the seed writes them;
on a hosted server records live in the runtime, so the first **Load sample rows** adds
them, and the second app reuses them by email. Each app keeps its own orders. Real
accounts are unchanged: the switch stays off.

## What the map API returns

`GET /api/map` adds `store: { on }` and, for each map object, one entry:

```json
{ "id": "map/customer", "kind": "object", "app": null, "name": "customer",
  "fields": [...], "records": 12,
  "usedBy": [ { "appId": "<app id>", "app": "<project id>", "table": "customer",
               "mode": "write", "asked": "write", "open": true, "granted": true } ] }
```

`mode` is what the app really has (the file's ask, lowered by the owner); `granted` is
false until the owner first sets a level. An app's `uses` entry shows the same real
level, and the file's ask in `asked`. On hosted, `records` adds the runtime's count.

A bound table is not listed again as the app's own object; the app lists it under
`uses`. App tables still show as `<app>/<table>`. Never a row value, never a secret.

## Not in step 1

Refs between map objects, copying old app rows into the map, a store larger than one
app's limits, and deleting the store. Per-person row rules now exist per app (see
[row scoping](../row-scoping.md)).

## Known limits

- **Erasing shared records.** There is no owner screen to erase records of a shared
  object. Today a record goes only through an app that may write the object.
- **Expired demo workspaces.** Shared rows have no purge date, so on the hosted demo a
  discarded workspace leaves its store items in DynamoDB. A store purge on workspace
  discard is the next step.
