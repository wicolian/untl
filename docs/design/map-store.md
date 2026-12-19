# The map store: one shared home for business objects

Status: step 1, behind a per-workspace switch that is off by default.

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
  app whose file declares it, if no row exists yet. The owner can then set the mode
  to `read`, `write` or `none` on the map. A later release never raises a mode the
  owner lowered. A release that drops `object` from a table deletes the binding.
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
`bindings: { customer: { store, object, mode } }`. Only the operator process (IAM)
can deploy or release, so the runtime trusts the field and guests cannot set it.
The runtime loads bound tables from `srow:`/`sidx:` and app tables from `row:`/
`tblidx:`, runs the function, and writes both in one `TransactWriteItems` with a
version check on both `tblmeta:<app>` and `smeta:<store>`. Store items carry no
`purgeAt`. A mode change on the map triggers a release so the app item stays current.

## Closing or deleting an app

Closing an app, letting it expire, or deleting its project never touches store rows.
The app's own tables behave as today. A new app that binds `customer` later sees
every row.

## Migration and switch

- The switch (`POST /api/map/store`) is off for every workspace. With it off, nothing
  changes, and an app file that declares `object` cannot launch. People see it as
  "Shared objects" on the Business map: one line under the title, also on an empty map.
- Turning it off keeps every row. Apps that use an object are refused until it is on.
- Existing app tables keep their rows and behaviour. Binding is opt-in per table.
- Turning a table into a binding on release does not move its old rows: they stay
  under the app id, hidden. Copying them into the map is a later step.
- Hosted apps refuse `object` until the runtime ships the hosted path.

## What the map API returns

`GET /api/map` adds `store: { on }` and, for each map object, one entry:

```json
{ "id": "map/customer", "kind": "object", "app": null, "name": "customer",
  "fields": [...], "records": 12,
  "usedBy": [ { "appId": "<app id>", "app": "<project id>", "table": "customer",
               "mode": "write", "open": true } ] }
```

A bound table is not listed again as the app's own object; the app lists it under
`uses`. App tables still show as `<app>/<table>`. Never a row value, never a secret.

## Not in step 1

Refs between map objects, copying old app rows into the map, a store larger than one
app's limits, deleting the store, and per-guest row rules inside a shared object.
