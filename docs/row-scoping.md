# Row scoping: who outside the workspace sees which rows

Each app has one row rule. It decides which rows of the app's tables a person
outside the workspace may read and change. The server applies it on every read and
every write, in both runtimes: the Rust server (`src/rows.rs`, `src/tables.rs`) and
the hosted runtime (`runtime/tables.js`, `runtime/dynamo.js`, `runtime/local.js`).

## The rule is one sentence

| Rule | Sentence on the Business map |
|---|---|
| Match on email | Each person sees rows where `owner_email` matches their email. |
| Match on email domain | Each person sees rows where `domain` matches their email domain. |
| Match on CRM company | Each person sees rows where `company` matches their company from the CRM contact. |
| Match on a list | Each person sees rows where `region` matches a list you assign. |
| Everyone | Everyone sees all rows. |
| No rule, signed-in people | Only you see rows. Set a rule before people outside sign in. |
| No rule, share link (old apps) | Everyone with the link sees all rows. |

- **Email:** the field holds the person's email. Case does not matter.
- **Email domain:** the field holds a domain (`acme.com`) or an email at it.
- **CRM company:** the server finds the person's contact rows in the workspace's map
  object `contact` (fields `email` and `company`, both can be changed in the rule),
  and matches the field to those companies.
- **A list you assign:** the owner gives each email a list of values (at most 500
  people, 20 values each).
- **Everyone** must be sent with `"confirm": true`. Without it the server answers 400:
  "Everyone would see every row. Confirm that this is what you want."

## Who it applies to

| Caller | No rule | Match rule | Everyone |
|---|---|---|---|
| Owner and builders in Studio | all rows | all rows | all rows |
| Person signed in on the app's own domain | no rows | their rows | all rows |
| Share link guest | all rows (old behaviour, kept) | no rows | all rows |

A table without the rule's field shows no rows to people outside. A person with no
rows still may add a row, like a form; who may call a function at all is the
function's own check (`who`, `ownerOnly`).

## Reads and writes

- **Read** (`db.get`, `db.list`, table routes): rows that do not match are left out.
- **Get, change or delete another person's row:** 404, with the same text as a row
  that does not exist, so nobody can tell the two apart.
- **Add:** an empty rule field takes the person's value when they have exactly one
  (their email, their domain). A row that names someone else is refused (403: "You
  can only add rows that belong to you.").
- **Change:** a change that would move a row out of the person's rows is refused
  (403: "You can only change rows so they stay yours.").
- **Refs:** a ref to a row the person cannot see counts as a missing row.

## API

| Call | Who | What |
|---|---|---|
| `GET /api/apps/{id}/rows` | owner, builders | `{rule, sentence, everyoneWithLink, check}` |
| `POST /api/apps/{id}/rows` `{"rule": ...}` | owner only | saves the rule (`null` clears it), sends it to the hosted app |
| `POST /api/apps/{id}/view-as` `{"email": ...}` | owner, builders | the rows of every table that this person would see, from the same code path as their own calls |

Rule shapes:

```json
{"kind": "match", "field": "owner_email", "by": "email"}
{"kind": "match", "field": "domain", "by": "domain"}
{"kind": "match", "field": "company", "by": "company", "contacts": {"object": "contact", "email": "email", "company": "company"}}
{"kind": "match", "field": "region", "by": "list", "assign": {"ana@acme.com": ["north"]}}
{"kind": "all", "confirm": true}
```

The Business map (`GET /api/map`) shows each launched app's rule as `rows: {rule,
sentence, everyoneWithLink}`.

## Publish check

`check` says what publishing to people outside would expose. It **blocks** when the
rule is Everyone and a table binds a sensitive map object (accounts, contacts,
customers, deals, employees, invoices, leads, opportunities, orders, patients,
payments, people, tickets, users). Connecting the app's own domain or turning on
sign-in is then refused (403) until the owner sends `confirmExposure: true`.

## Where the rule lives

- Rust: table `row_rules(app, owner, rule, updated)`.
- Hosted: attribute `rowRule` on the app item, set by the operator op `rows`. View-as
  on a hosted app is the operator op `view-as`.
- The rule stays when an app is closed and comes back if it is opened again.

A contact object used by a company rule is locked against outside inserts,
updates and deletes across the workspace. A hosted rule update sends the lock
to every live app. If delivery fails, save the rule again before sharing.

Access checks appear in Activity as **View as** followed by the address you
checked. These checks do not count as people using the app or actions run.

## Known limits

- A unique field and "still used by" errors on delete can tell a person that a row
  exists that they cannot see. They do not show its values.
- Assigned access (`/api/participate/...`) has no table routes today, so there is
  nothing for the rule to scope there. When it gets them, they must go through
  `rows::scope_as` like the site routes.
- The rule is per app. Two apps bound to one map object can have different rules;
  each app's rule decides what its own people see.
