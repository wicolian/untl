# Use cases and starters

Untl is for B2B SaaS teams of 20 to 500 people whose product, sales engineering, partnerships, devrel and ops teams need apps on company data faster than the engineering queue can ship them. This page lists the four use cases we lead with, the three starter apps behind them, and the rules the Business map uses to suggest them.

## The four use cases

| Use case | Who | Starter |
| --- | --- | --- |
| Event and partner portals | Devrel or partnerships running a hackathon or a partner program | Hackathon portal |
| Sales POC on the prospect's data | A sales engineer before a call | Sales POC |
| Internal admin console | Ops or support teams that change customer records | Admin console |
| Embedded dashboards and mini apps | Product teams with a customer who asks for something the roadmap does not have | Any starter or a new app, embedded with one script tag |

## The starters

A starter is a complete app file: a page, typed tables and server functions. Opening one makes no model call. It opens as a draft project in Studio, where you can change it in plain words with Nexus Auto or edit it by hand. Nothing is published until you publish it.

**Hackathon portal.** Three tabs. *Submit a project* takes a title, a team, an `https://` link and a summary. *Judge* takes a judge name, a project and a whole-number score from 1 to 10. Only the organizer can save scores, so a guest cannot score under a judge's name; scoring the same project again for the same judge replaces the earlier score. *Leaderboard* ranks projects by average score and shows how many judges scored each. The owner can load three sample projects and five scores. Embed it in your event site from **Share → Embed in a website**.

**Sales POC.** A records table, a bar chart and notes per record. The chart sums the first number column by the first text column, or counts records when there is no number column. Anyone with the link can add a record or a note. Opened without an object, it uses a sample Accounts shape (account, stage, amount, close date) and the owner can load five sample accounts.

**Admin console.** A records table where each change is a two-step action: choose the field, the new value and a reason, then review the before and after and choose **Confirm change**. Every change and every added record is written to an audit log with the time, the field, the old and new value and the reason. Server functions have no clock, so the time is the one the page sends; the function checks its format. Changes and new records are owner-only server functions. Opened without an object, it uses a sample Customers shape (name, email, plan, status).

### Shaped on your data

When a Sales POC or an Admin console opens from a map suggestion, its records table takes the object's name and up to 8 of its fields as columns. Field names become lowercase with `_`, `id` is skipped, and fields the source did not type are typed by name (`amount`, `total`, `price` become numbers; `date`, `created`, `placed` become dates). The first column is required.

The draft gets the columns, not the rows. Attach the same connected list to the app in Studio and the empty records table offers **Copy N rows from the list** (up to 200 rows). In the Admin console each copied row is logged.

## Suggested from your map

The Business map shows a "Suggested from your map" strip. The rules are fixed and run in the browser: the same map always gives the same suggestions, and no model is called. At most one suggestion per starter. The rules read connected lists and shared map objects; app tables count only when there are none, so an app opened from a suggestion does not become the next suggestion.

| Rule | Suggests |
| --- | --- |
| A people-like object (a name such as Customers, Members, Teams or Attendees, or an `email` field) and an event-like object (Submissions, Projects, Events, Registrations, Pitches) | Hackathon portal |
| An object with a number field and a date, `status` or `stage` field | Sales POC on that object |
| An object with a `status`, `stage`, `state` or `priority` field; else the object with the most records | Admin console on that object |

On the sample company in the demo, Orders has a total and a date, so the map suggests a Sales POC on Orders, and an Admin console on Customers.

## API

| Route | Credential | Body | Reply |
| --- | --- | --- | --- |
| `GET /api/templates/starters` | None | | `{"starters":[{"id","title","job"}]}` |
| `POST /api/templates/starter` | Owner session | `{"id":"hackathon"\|"sales-poc"\|"admin-console","object":{"name","fields":[{"name","type"}]}}`, `object` optional | `{"project","title"}`. `400` for an unknown starter, `401` when signed out. |
