# Templates, gallery and stand-ins

## Templates

A template is an app you can open again as a draft. Save one from any app or draft project, keep it private to your workspace, and publish the good ones to the public gallery so other workspaces can start from them too.

### What a template keeps

Save as template keeps the parts worth reusing and removes everything that belongs to one workspace only.

Kept:

- The manifest: table bindings by object name, the declared actions, which server functions are owner-only, the row rule shape (anyone with the link, or people the owner picks) and the end condition kind (a date).
- The pages and their theme.
- The server functions, the steps and the app's own tables, with their columns.

Removed, always:

- All rows. A template never carries record data, from the app's tables, its saved state or its snapshot. Opening a template writes no rows anywhere.
- Secrets: token-shaped strings (GitHub `gh*` keys, `sk-` keys, AWS keys, Slack tokens, Bearer tokens, long hex runs) are replaced with `[removed]`.
- Connection strings: `postgres://`, `postgresql://`, `mysql://`, `mongodb://` and any URL with a user and password in it are replaced with `[removed]`.
- Email addresses, replaced with `[email]`.
- The workspace's own email domain, replaced with `[domain]`.
- Embed origins, assistant settings and access plans. A template is never pre-published to anyone.

The save answer reports what was removed, per kind, so you can fix the app and save it again if the removal changed something you cared about.

### Sample rows

A template may include sample rows for the app's own tables, so the next person sees the app working before they connect anything. They are synthetic only: you confirm they are made up, they may contain no emails, secrets, connection strings or your workspace domain, they must use the table's own columns, and they never go on a table bound to a map object. Opening a template adds a `load_sample` function that fills the app's own tables on one click. Nothing loads by itself.

### Opening a template

Opening a template creates a draft project in your workspace, bound to your own map objects:

- Each table that declares an object is matched by object name. If your map has an object with the same name, the draft binds to it.
- Missing objects are asked for: you pick one of your own objects to bind instead, or you create the object on the Business map first.
- No rows are copied. The draft reads and writes your map store only. Sample rows come from the template itself, load on a click, and only into the app's own tables.

### Publishing to the public gallery

A saved template is private to its workspace. Publishing needs:

- A workspace owner. Builders can save and open templates; only owners publish, unpublish or remove.
- A title and a description (at least 10 characters).
- A clean no-data check: the stored template is scanned again for emails, secrets, connection strings, the workspace domain and rows. If anything is found, publishing is refused with the reason.

The public gallery lists published templates with their title, description and manifest. It never shows which workspace or person published one.

### API

| Route | Who | What |
| --- | --- | --- |
| `GET /api/market/templates` | any member | This workspace's templates plus the built-in stand-in example. |
| `GET /api/market/gallery` | any member | Every published template. |
| `POST /api/market/save` | owner, builder | Save an app (`appId`) or draft project (`projectId`) as a private template. |
| `POST /api/market/open` | owner, builder | Open a template as a draft. `objects` maps template object names to your own when a name does not match. |
| `POST /api/market/publish` | owner | Publish one of this workspace's templates. Needs `id`, `title`, `description`. |
| `POST /api/market/unpublish` | owner | Make a published template private again. |
| `POST /api/market/remove` | owner | Delete a template of this workspace. |

## Stand-ins

A stand-in is an app kind for covering a broken or missing tool. You say what gap it fills, where it plugs in, when it ends, and how to judge whether it was good enough. Then it runs like any other app on your workspace data.

| Part | What it answers |
| --- | --- |
| Gap | What it covers. The broken or missing tool, and the work that is waiting on it. |
| Slot | Where it plugs in: a GitHub check, a Slack channel, a webhook URL. |
| Until | When it ends: a date, or until the tool is back (for example until a status page returns healthy, or a URL returns 200). |
| Scorecard | What it did, what it cost, whether it was good enough. |

### The Code review stand-in

The built-in example template is the Code review stand-in. It appears in the Gallery for every workspace, ready to open as a draft.

- Gap: the paid code reviewer is down and pull requests are waiting for a review comment.
- Slot: a GitHub check, for example `github:<owner>/<repo>:review`.
- Until: a date, or until GitHub reports the tool is back.
- Scorecard: runs, matched, cost and verdict.

It uses only the GitHub tools that already exist:

- The `github.pulls` feed fills open pull requests into the app.
- The review step reads one pull request with `github.pull` (plus your notes) and returns a verdict (`approve` or `request_changes`), a one-line summary and a comment.
- The `post_review` action posts the review comment on the pull request with `github.review`. It always waits for your confirm.

No new GitHub permission is added. If the workspace has not connected GitHub, the app says so and the feed stays empty until it does.

### Opening and running it

1. Open the Gallery and pick the Code review stand-in.
2. Click Open as draft. It opens in Studio with the feed, the step and the action already declared.
3. Publish the app from Studio and connect GitHub. The feed fills every two minutes.
4. Review a pull request, check the verdict, then post the review comment.
5. When the tool is back or the date passes, close the app and keep its reviews table as the scorecard.

The stand-in runtime in `src/standins.rs` tracks the same shape for stand-ins that report runs through the event API: an active stand-in per slot, a score (runs, matched, compared, cost, tokens), a deadline and a goal, recovery checks for GitHub slots, and a handback receipt when it retires.
