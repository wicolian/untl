# Concepts

Untl has one long-lived part, the Business map, and many short-lived parts, the apps. This page names each part and says how they fit.

## Business map

Connect your business data once. Untl turns it into one Business map: the sources you connected, the business objects in them (such as Customer, Order, Invoice and Ticket), how those objects link, and which apps use them.

The map is built from definitions only. It shows what each app declares and what the workspace's lists hold. It never shows a row value or a secret. The map has three columns in Studio:

| Column | What it shows |
| --- | --- |
| Sources | Connections and lists, with their status. Connected lists are shared. |
| Business objects | Shared objects and app tables, with their fields and links. |
| Apps and actions | Each app, its state (such as Draft or Live), and its actions. |

![The Business map in Studio, with sources, business objects, and apps with their actions.](/shots/03-map-light.png)

The map stays. Apps retire. An app reads the map, and its results can come back to the map as a list.

## Objects, properties and lists

- **Objects** are the kinds of business things in your data: Customer, Order, Invoice, Ticket. Each one is a real record from your sources.
- **Properties** are the fields on each object, such as name, status and due date.
- **Lists** are the data you connect: a CSV or JSON file, Google Sheets, Postgres, an HTTP API, Jira, GitHub, Snowflake or Databricks Genie. A list stores an approved snapshot, the field labels, a description, a unique key and the source reference. Connected lists are shared by every app.

Untl treats `customers` and `customer` as the same name on the map.

## Links

Links say how objects connect. A customer places an order. An order is billed by an invoice. On the map, a link comes from a `ref` column in an app table or from a relationship between lists.

**Connections → Suggested links** looks for matching field names and declared unique keys in the records already saved in the workspace. A suggestion needs at least two matching keys and a match for at least 60% of nonblank rows. A link only records the relationship. Each app still needs approval for its fields. Use the manual link editor when names differ or data is sparse.

## Apps

An app is a short-lived piece of software for one job, built on the map. You make one in three ways:

- **New app** builds an app from a prompt with the selected model. With Nexus Auto the app is a small React project that the build sandbox type-checks and builds.
- **Templates** opens a starting point with sample data, with no model call.
- **My skills** reopens a saved app with no model call.

An app keeps its own tables by default. Its server functions read and write those tables. Its **actions** are what people may do, such as approve an order or send an invoice. Writes to a source system (Postgres, HTTP APIs, Jira, GitHub) always wait for the owner to confirm the exact write.

## Shared objects and grants

By default, app tables belong to each app: two apps with a Customer table keep two copies. Connected lists are shared.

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
- **Guests only through apps.** A guest reaches rows only with an app's share token, through that app's tables and functions.

## Publish and retire

- **Publish** puts the app on a link. Pick an end time: **1 day**, **3 days**, **1 week** or **Pick a time**. The link shows in the **App link** box.
- **Share** shows where else the app can go: **Embed in a website**, or **Domain and sign-in** for your own subdomain.
- **Close app** ends guest access at once. A new visit to the link shows **This link has closed**. The app also closes when its end time comes.
- After it closes, the results stay with the owner. Choose **Use as a source**, **Results report**, **Run again**, or **Save as skill**.

**Run again** keeps the title, code, attached fields, audience and end time length from last time. Each launch makes a new guest link and fresh access grants, and the app starts with empty results.

In **Apps → Archive settings**, choose manual deletion or deletion 1, 7, 30 or 90 days after an app closes. Manual deletion is the default.

## Versions

Every accepted change is a version: the first build, revisions, code edits, theme edits, imports, restores and agent pushes.

- **Restore** makes an older version the newest again. It never deletes.
- **Release** sends a version to the guests of a running link app. The same link, deadline, records and saved answers stay. Guests reload when they are not typing, or see "This app was updated. Reload".
- The version guests use is marked **Guests see this** in the History view.
- A project keeps 60 versions or 2 MB of files. Only the newest three versions keep a built page. Older ones are built again when you open them.
- An agent push never changes a running app. Only the signed-in owner releases a version.
- A running app with assigned access or a changed server action cannot be updated in place. Close it and launch the new version. To roll back, release an older version.

`GET /api/projects/{id}/repo.bundle` returns a git bundle with one commit per version, so `git clone` and `git log` show the history.

## Where an app runs

- **A link.** Anyone with the link can use the app until it ends.
- **Inside your product.** One script tag embeds the app inline, or as a chat button. You list the sites that may show it.
- **Your own subdomain.** Such as `support.example.com`, with email one-time-code sign-in and a rule for who may sign in.
- **Agents.** An agent with a short-lived token can draft apps, read results and push code versions. It can never publish.

See [API recommendations](/docs/api-recommendations/) for how each one works.
