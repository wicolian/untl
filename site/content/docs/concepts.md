# Concepts

Anyone can generate an app. Untl decides what it may touch, who may use it, and when it ends. It is the governed runtime for disposable software on company data: one long-lived part, the Business map, and many short-lived apps that run on three layers.

## The three layers

Every app on Untl, whether Untl's template-first builder made it or it was imported from Claude, Lovable, v0 or Codex, runs on the same three layers.

| Layer | What it does | Why it matters |
| --- | --- | --- |
| Business map | Connected sources become shared objects such as Account, Deal and Ticket. Apps read through the map, never copy it. | No per-app silos, no stale numbers. Deleting an app leaves its data on the map. |
| Scoped actions | Every write is a named action with a role check, an optional confirm, a required reason and a log entry. | Generated code has no raw write path. A write to an undeclared table is refused and undone. |
| Runtime | A hosted sandbox, end-user sign-in on your subdomain or share link, per-user row scoping checked on the server, and an end condition. | Output from a builder has no auth, tenancy or retirement. Untl adds all three. |

## Business map

Connect your business data once. Untl turns it into one Business map: the sources you connected, the business objects in them (such as Customer, Order, Invoice and Ticket), how those objects link, and which apps use them.

The map is built from definitions. It shows what each app declares and what the workspace's lists hold. It never shows a row value or a secret. The map opens as a list, with links written as sentences ("Customer has many Orders"); the graph is a toggle.

![The Business map in Studio: sources with health, objects with counts, and links written as sentences.](/shots/map-light.png)

- **Objects** are the kinds of business things in your data: Customer, Order, Invoice, Ticket.
- **Properties** are the fields on each object, such as name, status and due date.
- **Lists** are the data you connect: a CSV or JSON file, Google Sheets, Postgres, an HTTP API, Jira, GitHub, Snowflake, Databricks Genie, Slack channels or Fireflies call recordings. A list stores an approved snapshot, the field labels, a description, a unique key and the source reference. Connected lists are shared by every app.
- **Links** say how objects connect. On the map, a link comes from a `ref` column in an app table or from a relationship between lists.

Untl treats `customers` and `customer` as the same name on the map.

## Shared objects and grants

By default, app tables belong to each app. Connected lists are shared.

The owner can turn on **Shared objects** on the Business map. It is off by default. Then a table in an app file that names a map object reads and writes one shared set of records:

```json
"tables": {
  "customer": {
    "object": "customer",
    "access": "read",
    "columns": { "name": { "type": "text", "required": true }, "email": { "type": "text" } }
  }
}
```

- `object` names the map object. `access` is `read` or `write`. The default is `write`.
- The table can name only some of the object's fields. The app and its guests see and change only those fields.
- Shared records stay when every app is gone.

Access works like this:

- **The owner grants.** A new binding between an app and a map object starts at no access. The Business map shows **Grant access** for it. The owner picks read or write, never more than the app file asks.
- **A release never raises the level.** The level the owner set last is kept for each app and object.
- **Checked at every call.** A table with no access, or any shared table while the switch is off, is refused. A write through a read binding is refused.
- **One workspace only.** No request can name another workspace's store.
- **Guests only through apps.** A guest reaches rows only with an app's share token, through that app's tables and actions.

## Scoped actions

Every write an app makes goes through a named action: one of the app's server functions with a plain label, the tables it may change, who may run it, and an optional confirm step and required reason. The page reads with `useTable` and writes only with `call()`. See [Actions and row scoping](/docs/actions-and-rows/).

## Runtime, sign-in and rows

An app runs in a sandboxed frame and can be reached in three ways:

- **A share link.** Anyone with the link can use the app until it ends. When a row rule is set for the app, a link visitor sees no rows.
- **Your own subdomain.** Such as `support.example.com`, with email one-time-code sign-in. The owner chooses who may sign in: anyone with a code, one email domain, named emails, or contacts on a CRM deal. Signed-in people are subject to the app's row rule.
- **Embedded in your product.** One script tag embeds the app inline or as a chat button. You list the sites that may show it. Pre-authenticated embed for signed-in outside users is Coming.

The owner sets one row rule per app, written as a sentence: "Each person sees rows where email matches their email", their email domain, their company from a CRM contact, or a list you assign. The server applies it to every read and write. With no rule, outside people see no rows. **View as** shows the owner exactly what one person would see.

## End conditions

Every app has an end condition:

- **A date.** Publish asks for 1 day, 3 days, 1 week or a time you pick, within 365 days. The app closes when the time comes.
- **A deal stage.** Tie the app to a HubSpot deal or a Salesforce opportunity. It closes when the stage turns Closed Won or Closed Lost, whichever comes first with its own end time.
- **By hand.** **Close app** ends access at once.

When an app closes, a new visit shows the end page. Results stay on the map, and the owner can push the result to the CRM, run the app again, save it as a template, or promote it to a spec.

## Versions

Every accepted change is a version: the first build, revisions, code edits, theme edits, imports, restores and agent pushes.

- **Restore** makes an older version the newest again. It never deletes.
- **Release** sends a version to the guests of a running link app. The same link, deadline, records and saved answers stay.
- A project keeps 60 versions or 2 MB of files. An agent push never changes a running app.
- `GET /api/projects/{id}/repo.bundle` returns a git bundle with one commit per version.

## The manifest

The app manifest (`untl.json`) is the app as code: one JSON file that names the app, its page, the map objects and fields it reads, the actions it may call, who may sign in, the row rule and the end condition. Import reads an app from it, and export returns the same file for any existing app. See [Import and the manifest](/docs/import/).
