# The deal loop: POC apps for sales engineering

A sales engineer builds a proof of concept for a prospect on the map, shares it, sees who used it, and ends it when the
deal closes. The result goes back to the CRM, and engineering gets a spec to build the real thing from.

```mermaid
flowchart LR
  A[POC starter + prospect] --> B[Launch, share with the prospect]
  B --> C[Usage feed: who, when, which actions]
  B --> D{Deal stage}
  D -- Closed Won / Closed Lost --> E[App closes, result kept on the map]
  E --> F[Push result to CRM: note on the deal]
  E --> G[Promote to spec: manifest + spec + reference build]
  G --> H[Engineering agent: untl_promote_spec]
```

This page is the contract for the Studio screens. The server side is done; the screens mount these routes.

## Roles

| Route group | Owner | Builder | Viewer | Guest (share link) |
|---|---|---|---|---|
| CRM connections (`/api/crm`, `/api/crm/hubspot`, `/api/crm/salesforce`) | read, write | read only | refused | none |
| Deal picker, contacts, results | yes | yes | refused (403 `ROLE_FORBIDDEN`) | none |
| App deal, until, push, usage, spec | yes, own workspace apps | yes, own workspace apps | refused | none |
| Agent spec export (`/api/agent/apps/{id}/spec`) | through an agent token with app drafting on | | | |

An app in another workspace answers 404, never 403, so ids do not leak.

## 1. POC starters

`GET /api/templates/starters` lists eight starters, including the Buildathon portal for events and Auroral Basin for play. The three POC ones:

| id | What the prospect gets | Actions (label, who) |
|---|---|---|
| `poc-dashboard` | KPI tiles, a bar chart and a table, filtered to the prospect | Open the dashboard (anyone), Load sample data (owner) |
| `poc-approval` | Submit a request; your team approves or rejects with a reason; status for all | Submit a request (anyone), Approve a request (owner), Reject a request with a reason (owner), Load sample data (owner) |
| `poc-integration` | The prospect's records run through a mocked Read, Map, Send step, with a log | Run the integration preview (anyone), Add a record (anyone), Clear the log (owner), Load sample data (owner) |

`POST /api/templates/starter`

```json
{ "id": "poc-dashboard", "prospect": "Northwind", "object": { "name": "accounts", "fields": [{ "name": "account", "type": "text" }] } }
```

- `prospect` is optional. It titles the app (`POC: custom dashboard: Northwind`) and filters rows on the server, on the
  first column named `account`, `prospect`, `company`, `customer`, `account_name` or `company_name` (else the first column).
- `object` is optional. When given, the records table binds to that map object, read only. Without it the app keeps its
  own table and offers sample data.
- No model call. The reply is `{ "project": "<project id>", "title": "..." }`, the same as every starter.

Action labels come from the server (`templates::action_label`), so the usage feed and the spec show
"Approve a request", not `approve_request`.

Owner controls (Decide, Load sample data, Clear the log) show only to the workspace side. Each POC page calls an
owner-only `can_manage` function once on load; on the share link it is refused, so the prospect never sees a button
that would refuse them. The server still checks every owner action on its own.

## 2. CRM connections

`GET /api/crm`

```json
{ "hubspot": { "connected": true, "label": "HubSpot", "auth": "private app token" }, "salesforce": { "connected": false } }
```

`POST /api/crm/hubspot` (owner only): `{ "token": "pat-..." }`. Untl checks the token with one read call before it saves.

`POST /api/crm/salesforce` (owner only), one of:

```json
{ "instanceUrl": "https://acme.my.salesforce.com", "accessToken": "00D..." }
{ "instanceUrl": "https://acme.my.salesforce.com", "clientId": "...", "clientSecret": "..." }
{ "instanceUrl": "https://acme.my.salesforce.com", "clientId": "...", "clientSecret": "...", "username": "...", "password": "..." }
```

- The second form is the OAuth client credentials flow, the third the username-password flow. New Salesforce orgs turn
  the username-password flow off by default, so suggest client credentials first. With either login, Untl gets a new
  access token by itself when the old one expires.
- `instanceUrl` must be the org's My Domain: `https://<name>.my.salesforce.com`, no port, no path.
- `{ "remove": true }` on either route disconnects it.
- Reply: `{ "ok": true, "connected": true, "label": "..." }`. Tokens are sealed like every other connection secret
  and are never returned by any route, the spec export included.
- Untl calls only `api.hubapi.com` and the My Domain host, over HTTPS, and never follows a redirect.

## 3. End an app when the deal closes

Deal ids are `hubspot:<deal id>` or `salesforce:<opportunity id>`.

Deal picker: `GET /api/crm/deals?q=north&provider=hubspot` (both optional; `q` keeps letters, digits, spaces, `.`, `-`, `&`).

```json
{ "deals": [{ "id": "hubspot:123", "provider": "hubspot", "name": "Northwind renewal", "stage": "contractsent", "closed": false, "won": false, "amount": "12000" }],
  "errors": [{ "provider": "salesforce", "error": "Salesforce refused the token. Connect it again in Studio." }] }
```

One CRM failing does not hide the other one's deals; show `errors` as a quiet line under the list.

Contacts for the share sheet: `GET /api/crm/deals/{id}/contacts` gives `{ "deal": "hubspot:123", "contacts": [{ "name": "Ana Ruiz", "email": "ana@northwind.example" }] }`.
Use them to fill the site sign-in email list, so the right people at the prospect can open the POC.

Set the end condition: `POST /api/apps/{id}/until` with `{ "deal": "hubspot:123" }`, or `{ "deal": null }` to clear it.
The Access sheet saves every end kind through `POST /api/apps/{id}/end` with
`{ "kind": "date", "at": <ms> }`, `{ "kind": "deal", "deal": "hubspot:123" }` (the
deal id is optional: without one the kind is kept for the owner to pick a deal),
`{ "kind": "goal", "label": "..." }` or `{ "kind": "manual" }`. The date stays the
latest end; goal and manual keep the app open until the owner closes it. The app
read includes the last saved kind as `end`.
Reply: `{ "deal": {...}, "until": "Closed Won or Closed Lost" }`. A deal that is already closed is refused (400). A
closed app is refused (409). The app keeps its own end time too; whichever comes first closes it.

Status: `GET /api/apps/{id}/deal`

```json
{ "deal": { "id": "hubspot:123", "provider": "hubspot", "name": "Northwind renewal", "stage": "closedwon", "checkedAt": 1766190000000, "outcome": "won", "endedAt": 1766190000000 } }
```

`outcome` is `won`, `lost` or `null` while open.

Outcome summary: `GET /api/apps/{id}/outcome` returns `{ id, title, createdAt,
deadline, closedAt, tables: [{ name, rows, count }], tablesKept, records, deal }`
for a closed app. Local apps read `app_rows` directly (own tables and bound map
objects); hosted apps ask the runtime for each table. `records` is the total rows
saved.

Close page next moves: `POST /api/apps/{id}/template` saves the app as a private
template (its own title and a default description when the body is empty), and
`POST /api/apps/{id}/promote` returns the same spec bundle as
`GET /api/apps/{id}/spec`. When the stage turns Closed Won or Closed Lost, Untl closes the app on the
same path as a manual close and keeps a result row. Other stages never close it.

When the check runs:

- A private server checks every open app's deal every 5 minutes.
- Every server, the hosted one included, checks again when someone opens `GET /api/apps/{id}/deal` and the last check is
  older than a minute. Show the deal chip on the app page so a view keeps it current.

## 4. Usage feed

Untl records opens (a person opening again within 30 minutes counts once), saves and server actions for each app, on the
share link and on the site sign-in. Site visitors show by email; share-link visitors show as "Link visitor".

`GET /api/apps/{id}/usage`

```json
{ "app": "a1", "title": "POC: approval flow: Northwind",
  "summary": { "opens": 14, "saves": 3, "actions": 9, "people": 4,
    "peopleList": [{ "who": "ana@northwind.example", "opens": 6, "actions": 5, "saves": 1, "firstAt": 0, "lastAt": 0 }],
    "topActions": [{ "label": "Submit a request", "count": 5 }], "firstAt": 0, "lastAt": 0 },
  "events": [{ "at": 0, "who": "ana@northwind.example", "kind": "action", "label": "Submit a request" }] }
```

`events` is the latest 200, newest first. `kind` is `open`, `save` or `action`.

Weekly digest data: `GET /api/usage/digest?days=7` (1 to 31) gives
`{ "from", "to", "days", "opens", "actions", "apps": [{ "id", "title", "status", "deal", "opens", "actions", "saves", "people", "topActions", "lastAt" }] }`
for every app that was open during the window (up to 200), with zeros where nothing happened. Untl does not send the digest itself yet; a scheduled job or the Studio home
can read it.

## 5. Push the result to the CRM

`POST /api/apps/{id}/crm/push` with `{ "note": "optional extra text, up to 2000 characters" }`.

Untl writes one note on the HubSpot deal (a note associated with the deal) or one completed Task on the Salesforce
opportunity, with the app's status and usage:

```
Untl POC: POC: approval flow: Northwind
Status: closed
Usage: 4 people, 14 opens, 9 actions, 3 saves.
Top actions: Submit a request (5), Approve a request (3).
Opened by: ana@northwind.example, Link visitor.
```

Reply: `{ "ok": true, "provider": "hubspot", "noteId": "...", "text": "..." }`. The result stays on the map:
`GET /api/crm/results` lists every kept result, newest first, with `pushed: true` once sent. An app needs a deal set
(section 3) before it can push.

## 6. Promote to spec

`GET /api/apps/{id}/spec` gives the bundle as JSON; add `?download=1` for a file download (`<title>-spec.json`).

```json
{ "id": "a1", "format": "untl/spec-v1", "exportedAt": 0,
  "app": { "id": "a1", "title": "...", "createdAt": 0, "deadline": 0, "closedAt": 0 },
  "manifest": {
    "tables": ["records"],
    "bindings": [{ "table": "records", "object": "accounts", "access": "read" }],
    "actions": [{ "name": "approve_request", "label": "Approve a request", "who": "owner" }],
    "connectorActions": [], "feeds": [],
    "roles": [{ "role": "workspace", "who": "...", "can": [] }, { "role": "prospect", "who": "...", "can": [] }],
    "endCondition": { "deadline": 0, "deal": { "id": "hubspot:123", "provider": "hubspot", "name": "...", "until": "Closed Won or Closed Lost" } } },
  "spec": "# ...plain spec: what it does, who used it, usage numbers, the result...",
  "usage": { "people": 4, "opens": 14, "actions": 9, "saves": 3, "topActions": [], "peopleList": [] },
  "results": [],
  "reference": { "file": "app.untl.html", "text": "<!doctype html>..." },
  "note": "..." }
```

What it never holds: CRM tokens, connection secrets, the share key, saved rows (the app's data blocks are stripped from
the reference build), and anything from another workspace. A final pass replaces every workspace secret it finds with
`[removed]`.

For the engineering agent: start the MCP server with `node agent/untl.mjs mcp --deal` and call `untl_promote_spec` with
the app id. The tool name uses `_` because MCP clients refuse dots in tool names. It needs an agent token with app
drafting turned on, like the other Studio tools.

## Mount line for Studio

The screens are owned by the Studio design work. Suggested places:

- New app sheet: the three POC starters, with a "Prospect" field and the map object picker.
- App page: a deal chip (`GET /api/apps/{id}/deal`), "Run until the deal closes" (deal picker + `until`), a Usage tab
  (`/usage`), and "Push result to CRM" and "Download spec" buttons once the app closes.
- Connections: HubSpot and Salesforce cards next to the other connections.

## Limits today

- Row scoping: the prospect filter runs in the app's server action. A guest can still read a bound table through the
  sandbox table API. Per-person row rules come with the row scoping work, not here.
- Hosted servers have no background loop, so a hosted app closes on the next view of its deal chip after the deal closes,
  not at the exact minute. A scheduled operator job can call the same check later.
- Action labels live on the server for the POC starters. An app file cannot declare its own labels yet; other apps show a
  readable form of the action name.
- The digest is data only; no email goes out.
