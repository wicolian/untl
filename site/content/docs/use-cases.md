# Use cases and starters

Untl leads with one job: sales engineers at B2B data and dev-tool companies shipping a working POC of a missing feature by the next call, open until the deal closes. The same runtime covers partner portals, ops consoles, customer mini apps and stand-ins.

## The lead use case: sales engineering POCs

| Who | What they need | What Untl does | What happens at the close |
| --- | --- | --- | --- |
| A sales engineer before the next prospect call | A working proof of a missing feature on the prospect's data, without an engineer-week | Connect the product's demo dataset or database read-only, open a POC starter, put it on your subdomain with the prospect's sign-in and row rule | The app ends when the deal turns Closed Won or Closed Lost. The result goes to the CRM as a note, and engineering gets a spec |

The loop has five steps: connect, build, share, watch and close. See [The deal loop](/docs/deal-loop/).

## Other uses

| Use case | Who | Starter | Status |
| --- | --- | --- | --- |
| Partner and event portals | Devrel or partnerships running a hackathon or a partner program | Buildathon portal, Hackathon portal | Available |
| Ops consoles | Ops or support teams that change customer records | Admin console | Available. Confirmed writes to Postgres, HTTP APIs, Jira and GitHub work today; action-level write-back to source systems is Coming |
| Customer mini apps | Product teams with a customer asking for something the roadmap does not have yet | Any starter or a new app, embedded with one script tag | Available. Pre-authenticated embed for signed-in outside users is Coming |
| Stand-ins | A team covering a broken or missing tool | Code review stand-in in the Gallery | Available |

## The starters

A starter is a complete app file: a page, typed tables and server functions. Opening one makes no model call. It opens as a draft project in Studio, where you can change it in plain words with Nexus Auto or edit it by hand. Nothing is published until you publish it.

### POC starters

The three POC starters take an optional prospect name and an optional map object. The prospect name titles the app and filters rows on the server on the first column named `account`, `prospect`, `company`, `customer`, `account_name` or `company_name` (else the first column). With a map object, the records table binds to that object, read only. Without one, the app keeps its own table and offers sample data.

| Starter | What the prospect gets | Actions |
| --- | --- | --- |
| Custom dashboard (`poc-dashboard`) | KPI tiles, a bar chart and a table, filtered to the prospect | Open the dashboard (anyone), Load sample data (owner) |
| Approval flow (`poc-approval`) | Submit a request; your team approves or rejects with a reason; status for all | Submit a request (anyone), Approve a request (owner), Reject a request with a reason (owner), Load sample data (owner) |
| Integration preview (`poc-integration`) | The prospect's records run through a mocked Read, Map, Send step, with a log | Run the integration preview (anyone), Add a record (anyone), Clear the log (owner), Load sample data (owner) |

### The other starters

**Auroral Basin: voxel world** (`auroral-basin`). Walk with WASD, mine with a left click and place a block with a right click. Press 8 to select a lamp and N for night. Each published copy saves changes in its own `block_edits` table.

**Buildathon portal.** A full event portal for organizers, builders and judges, built for the row rule "Each person sees rows where email matches their email". *Registration* takes name, email, country, track, model option, team size and links; organizers approve or reject with a reason and set startup verification. *Builder dashboard* shows the track, model option, status chips, team members, a live countdown to the event end and more activities: a builder intro video, community demos (up to 5 takes of 3 minutes each, with a community goal counter), and challenges with release times, entries and a claim history. *Project submission* takes a title, an overview up to 180 characters, a public repo URL, a demo video URL, builders, track, coding agent and model option, social profiles, and a private usage proof (account ID plus two screenshots, shrunk in the browser and visible only to organizers). A readiness toggle resets when anything changes; Submit works only when the project is complete and ready, and the form locks after the event end. *Judging* uses a weighted rubric (business value 30, market readiness 25, technical execution 20, presentation 20, documentation 5). Organizers sync judge sheets, named judges sign in by email and score each criterion from 1 to 10 with a note, the leaderboard ranks by weighted average, and the organizer publishes results so each builder sees their rank on their dashboard. The tables `participants` and `submissions` bind to map objects of the same name when the workspace has them. The owner can load fictional sample builders, projects, proof, demos, claims and scores.

**Hackathon portal.** Three tabs. *Submit a project* takes a title, a team, an `https://` link and a summary. *Judge* takes a judge name, a project and a whole-number score from 1 to 10. Only the organizer can save scores, so a guest cannot score under a judge's name; scoring the same project again for the same judge replaces the earlier score. *Leaderboard* ranks projects by average score and shows how many judges scored each. The owner can load three sample projects and five scores. Embed it in your event site from the Access sheet.

**Sales POC.** A records table, a bar chart and notes per record. The chart sums the first number column by the first text column, or counts records when there is no number column. Anyone with the link can add a record or a note. Opened without an object, it uses a sample Accounts shape (account, stage, amount, close date) and the owner can load five sample accounts.

**Admin console.** A records table where each change is a two-step action: choose the field, the new value and a reason, then review the before and after and choose **Confirm change**. Every change and every added record is written to an audit log with the time, the field, the old and new value and the reason. Changes and new records are owner-only server functions. Opened without an object, it uses a sample Customers shape (name, email, plan, status).

### Shaped on your data

When a starter opens from a map suggestion, its records table takes the object's name and up to 8 of its fields as columns. Field names become lowercase with `_`, `id` is skipped, and fields the source did not type are typed by name (`amount`, `total`, `price` become numbers; `date`, `created`, `placed` become dates). The first column is required.

The draft gets the columns, not the rows. Attach the same connected list to the app in Studio and the empty records table offers **Copy N rows from the list** (up to 200 rows). In the Admin console each copied row is logged.

## Suggested from your map

The Business map shows a "Suggested from your map" strip. The rules are fixed and run in the browser: the same map always gives the same suggestions, and no model is called. At most one suggestion per starter. The rules read connected lists and shared map objects; app tables count only when there are none, so an app opened from a suggestion does not become the next suggestion.

| Rule | Suggests |
| --- | --- |
| A people-like object (a name such as Customers, Members, Teams or Attendees, or an `email` field) and an event-like object (Submissions, Projects, Events, Registrations, Pitches) | Hackathon portal |
| An object with a number field and a date, `status` or `stage` field | Sales POC on that object |
| An object with a `status`, `stage`, `state` or `priority` field; else the object with the most records | Admin console on that object |

## API

| Route | Credential | Body | Reply |
| --- | --- | --- | --- |
| `GET /api/templates/starters` | None | | `{"starters":[{"id","title","job"}]}` |
| `POST /api/templates/starter` | Owner session | `{"id":"auroral-basin"\|"buildathon"\|"hackathon"\|"sales-poc"\|"admin-console"\|"poc-dashboard"\|"poc-approval"\|"poc-integration","object":{"name","fields":[{"name","type"}]},"prospect":"Northwind"}`, `object` and `prospect` optional | `{"project","title"}`. `400` for an unknown starter, `401` when signed out. |
