# Templates and the gallery

A template is an app you can open again as a draft. Save one from any app or
draft project, keep it private to your workspace, and publish the good ones to
the public gallery so other workspaces can start from them too.

## What a template keeps

Save as template keeps the parts worth reusing and removes everything that
belongs to one workspace only.

Kept:

- The manifest: table bindings by object name, the declared actions, which
  server functions are owner-only, the row rule shape (anyone with the link,
  or people the owner picks) and the end condition kind (a date).
- The pages and their theme.
- The server functions, the steps and the app's own tables, with their
  columns.

Removed, always:

- All rows. A template never carries record data, from the app's tables, its
  saved state or its snapshot. Opening a template writes no rows anywhere.
- Secrets: token-shaped strings (GitHub `gh*` keys, `sk-` keys, AWS keys,
  Slack tokens, Bearer tokens, long hex runs) are replaced with `[removed]`.
- Connection strings: `postgres://`, `postgresql://`, `mysql://`,
  `mongodb://` and any URL with a user and password in it are replaced with
  `[removed]`.
- Email addresses, replaced with `[email]`.
- The workspace's own email domain, replaced with `[domain]`. This is how a
  template stops leaking the company it came from.
- Embed origins, assistant settings and access plans. A template is never
  pre-published to anyone.

The save answer reports what was removed, per kind, so you can fix the app and
save it again if the removal changed something you cared about.

## Sample rows

A template may include sample rows for the app's own tables, so the next
person sees the app working before they connect anything. They are synthetic
only: you confirm they are made up, they may contain no emails, secrets,
connection strings or your workspace domain, they must use the table's own
columns, and they never go on a table bound to a map object (those tables read
your map's data). Opening a template adds a `load_sample` function that fills
the app's own tables on one click. Nothing loads by itself.

## Opening a template

Opening a template creates a draft project in your workspace, bound to your
own map objects:

- Each table that declares an object is matched by object name. If your map
  has an object with the same name, the draft binds to it.
- Missing objects are asked for: you pick one of your own objects to bind
  instead, or you create the object on the Business map first.
- No rows are copied. The draft reads and writes your map store only. Sample
  rows come from the template itself, load on a click, and only into the
  app's own tables.

## Publishing to the public gallery

A saved template is private to its workspace. Publishing needs:

- A workspace owner. Builders can save and open templates; only owners
  publish, unpublish or remove.
- A title and a description (at least 10 characters).
- A clean no-data check: the stored template is scanned again for emails,
  secrets, connection strings, the workspace domain and rows. If anything is
  found, publishing is refused with the reason.

The public gallery lists published templates with their title, description and
manifest. It never shows which workspace or person published one.

## The API

| Route | Who | What |
|---|---|---|
| `GET /api/market/templates` | any member | This workspace's templates plus the built-in stand-in example. |
| `GET /api/market/gallery` | any member | Every published template. |
| `POST /api/market/save` | owner, builder | Save an app (`appId`) or draft project (`projectId`) as a private template. |
| `POST /api/market/open` | owner, builder | Open a template as a draft. `objects` maps template object names to your own when a name does not match. |
| `POST /api/market/publish` | owner | Publish one of this workspace's templates. Needs `id`, `title`, `description`. |
| `POST /api/market/unpublish` | owner | Make a published template private again. |
| `POST /api/market/remove` | owner | Delete a template of this workspace. |

See [stand-ins.md](stand-ins.md) for the stand-in app kind and the Code review
stand-in example.
