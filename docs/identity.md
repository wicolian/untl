# Identity matching: one account across sources

Status: step 1. Self-hosted store (SQLite) only. Narrow on purpose: account-like objects.

## Why

The map store (`docs/design/map-store.md`) gives a workspace one set of records per
object. But the same company still shows up once per source: "Acme" in the CRM list,
"ACME Inc." in the product database list, "acme" on the map. An app bound to `account`
sees only the map rows, and an owner who connects three tools has three Acmes. Matching
turns those into one canonical record that apps read through, and keeps every source as
it is. Six months of matched identities is history a competitor cannot import.

## Words

- **Source record**: one row in a source. `map:<object>` with a store row id, or
  `list:<list id>` with the list's key value (`#<n>`, its position, when the list has no
  key).
- **Canonical record**: one account on the map that links to each source record it
  stands for. Apps see it under one store row id, its **anchor**.
- **Candidate**: two source records from different sources that look like one account,
  with the reason.

## Which records take part

For an object named like an account (`account`, `customer`, `company`, `organization`,
`client`, singular or plural, last word of the name), the records are:

1. the object's own store rows,
2. store rows of other account-like objects in the workspace,
3. rows of connected lists whose name ends in one of those words ("HubSpot companies",
   "Product accounts", "Zendesk organizations").

Everything is read with the workspace id from the session. No request names a store or
another workspace, so a record of workspace B can never be proposed, accepted or
rejected in workspace A (404).

## Candidates

Exact keys first, then similar names. Fields are recognised by name:

| Key | Fields | Normalised |
|---|---|---|
| CRM id | `crm_id`, `hubspot_id`, `salesforce_id`, `sfdc_id`, `hs_object_id`, any `*crm*id` | trimmed text |
| Domain | `domain`, `website`, `url`, `homepage`, and `email`, `billing_email` | host without scheme, `www.`, path; personal mail (gmail.com, outlook.com, ...) is no key |
| Name | `name`, `company`, `account_name`, `organization`, `customer_name`, ... | lowercase, accents folded, punctuation dropped, `&` as "and", leading "the" and trailing legal words (Inc, Ltd, LLC, GmbH, Corp, Co, PLC, SA, AG, BV, Pty, Pvt, ...) removed |

A pair with the same CRM id, domain or name is proposed with that reason ("Same domain
acme.com"). Then records that share a name word are compared by Jaro-Winkler (after the
strsim crate) and word overlap; 0.9 or more is proposed as "Similar names (93%)". A
key or word shared by more than 50 records is ignored as noise, and so is a domain or CRM id
that two records of one source share (people at one company, a shared mail host). At most 200 pairs are
shown, strongest reason first, one pair per two groups.

Not proposed: two records of the same source, two records already in one canonical
record, a record already matched on another object, and any pair whose acceptance would
put a rejected pair into one record.

## Review

The Business map shows one line per account object with open pairs: "3 possible matches
in account" (the map's conflict state). Review shows each pair side by side with the
reason and two actions:

- **Same company** (accept): both records become one canonical record, or join the one
  either is already in; two canonical records join into one.
- **Different** (reject): the pair is remembered and never proposed again, also not
  through a record either side joins later. Accepting it by hand is refused (409).

Owner only: the review routes are POSTs that the member policy leaves unmapped, so
builders and viewers can read the review but not change it.

**Auto-accept** is off by default. When the owner turns it on, pairs with the same CRM
id or domain are accepted at once, and again each time the review opens. Names and
similar names always wait for the owner. Auto-accept never overrides a rejection.

## The canonical record

- **Where it lives.** `identity_records` (one row per canonical record, with its anchor)
  and `identity_links` (one row per source record, unique per workspace). Nothing is
  copied or deleted at a source.
- **Anchor.** The earliest store row of the object among the members. If no member is a
  store row (two lists only), the server makes one empty store row to carry the record,
  so apps bound to the object see it. That row counts toward the store's limits.
- **Merged values.** For each field of the object: the value from the source the owner
  picked for that field, if it has one; otherwise the first value in the usual order:
  the object's own rows, then other map objects, then lists in the order they were
  connected. A list field with another name but the same role fills the field (a CRM's
  `company` fills `name`, its `website` fills `domain`).
- **Precedence** is set per field ("HubSpot companies wins name, Product accounts wins
  plan") in the review's settings.

## Reads, writes and row scoping

`tables.rs` reads a shared object through `identity::read_through` and
`identity::read_one`. With no canonical record for the object, reads are exactly as
before.

- A list shows one row per canonical record, under the anchor id, with merged values.
  Other store rows of the record are folded in and not listed on their own.
- `db.get` of any member id returns the merged record.
- **Row scoping holds for the merged row and for every record inside it.** A signed-in
  person sees a canonical record only when the merged row passes the app's rule, every
  store row of the object inside it passes on its own, and every other member that
  carries the rule's field passes too. So a wrong match (Initech with a CRM record that
  has Globex's website) is hidden from both Initech and Globex people instead of showing
  one company another's record. The owner still sees it and can split it.
- **Actions** (named functions) check the rule on the merged row plus the change, then
  write the change to the store row they named, never into the sources. A split leaves
  that write with that row.
- **Delete** of a matched record is refused with "Split it on the Business map before
  deleting it": deleting from an app must not remove records that other sources hold.

## Split

Split removes the canonical record and its links. Each source record reads as it did
before. A row the server made for the record is removed when it is still empty; if an
app wrote to it, it stays as a record of its own. "Split" can also remember the pairs as
rejected (`reject: true`); the review's Split does not, so the owner can match again.

## History

Every merge, split and rejection is an event (`identity_events`), tied to each source
record and the anchor (`identity_event_refs`), so it outlives a split.
`GET /api/matches/{object}/history/{id}` returns the events of a record, by the row id
apps see, a member row id or the canonical record id, oldest first: kind, who (`owner`
or `auto`), when and the reason. The per-object action timeline can merge these in.

## API

| Route | Who | What |
|---|---|---|
| `GET /api/matches` | members | Per account object: open pairs, matched records, auto. Counts only. |
| `GET /api/matches/{object}` | members | Candidates, matched records, sources, fields, settings. |
| `POST /api/matches/{object}/scan` | owner | Run auto-accept (when on), then the same as GET. |
| `POST /api/matches/{object}/accept` | owner | `{a: {source, id}, b: {source, id}}` |
| `POST /api/matches/{object}/reject` | owner | Same body. |
| `POST /api/matches/{object}/split` | owner | `{record, reject?}`; `record` may be the anchor id. |
| `POST /api/matches/{object}/settings` | owner | `{auto?, precedence?: {field: source or null}}` |
| `GET /api/matches/{object}/history/{id}` | members | Events of one record. |

## Hosted apps

Hosted apps read through the same canonical records. The Studio sends the accepted
groups, the object's fields and the per-field source choice inside each table's
binding (`match`), with the deploy and again on every accept, split, reject, settings
change or auto-accept scan (`op: bindings`). The runtime folds the groups into one
row under the anchor id, applies the row rule to the merged row and every part, and
writes an action's change only to the store row it named. A split pushes bindings
with the group gone, so each record reads as stored again. A rejected pair is never
proposed again, and matching never crosses workspaces.

A hosted app accepts up to 5,000 groups per table and 256 KiB of UTF-8 match data
across all its bindings. Binding the same object twice counts twice. If a change
is too large, split groups on the Business map or bind fewer tables before
publishing again. The runtime never applies a truncated set.

## Not in step 1

- Matching objects other than accounts (contacts, deals), and field mapping beyond the
  name, domain, email and CRM id roles.
- Matching two records of the same source (duplicates inside one CRM).
- A list without a key uses row positions as ids: a refresh that reorders the list
  points links at other rows. Give account lists a key.
- Write-back to sources: a canonical record never changes a source system.
