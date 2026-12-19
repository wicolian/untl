# The deal loop

A sales engineer builds a proof of concept for a prospect on the map, shares it, sees who used it, and ends it when the deal closes. The result goes back to the CRM, and engineering gets a spec to build the real thing from.

```mermaid
flowchart LR
  A[POC starter and prospect] --> B[Launch, share with the prospect]
  B --> C[Usage feed: who, when, which actions]
  B --> D{Deal stage}
  D -- Closed Won / Closed Lost --> E[App closes, result kept on the map]
  E --> F[Push result to CRM: note on the deal]
  E --> G[Promote to spec: manifest, spec and reference build]
```

## Roles

| Route group | Owner | Builder | Viewer | Guest (share link) |
| --- | --- | --- | --- | --- |
| CRM connections (`/api/crm`, `/api/crm/hubspot`, `/api/crm/salesforce`) | read, write | read only | refused | none |
| Deal picker, contacts, results | yes | yes | refused (403 `ROLE_FORBIDDEN`) | none |
| App deal, until, push, usage, spec | yes, own workspace apps | yes, own workspace apps | refused | none |

An app in another workspace answers 404, never 403, so ids do not leak.

## 1. POC starters

`GET /api/templates/starters` lists the starters. The three POC starters are `poc-dashboard`, `poc-approval` and `poc-integration`. See [Use cases and starters](/docs/use-cases/) for what each one does and its actions.

```json
POST /api/templates/starter
{ "id": "poc-dashboard", "prospect": "Northwind", "object": { "name": "accounts", "fields": [{ "name": "account", "type": "text" }] } }
```

- `prospect` is optional. It titles the app (`POC: custom dashboard: Northwind`) and filters rows on the server, on the first column named `account`, `prospect`, `company`, `customer`, `account_name` or `company_name` (else the first column).
- `object` is optional. When given, the records table binds to that map object, read only. Without it the app keeps its own table and offers sample data.
- No model call. The reply is `{ "project": {...}, "title": "..." }`, the same as every starter.

## 2. CRM connections

`GET /api/crm` returns whether HubSpot and Salesforce are connected. `POST /api/crm/hubspot` (owner only) takes `{ "token": "pat-..." }` and checks the token with one read call before saving. `POST /api/crm/salesforce` (owner only) takes one of:

```json
{ "instanceUrl": "https://acme.my.salesforce.com", "accessToken": "00D..." }
{ "instanceUrl": "https://acme.my.salesforce.com", "clientId": "...", "clientSecret": "..." }
{ "instanceUrl": "https://acme.my.salesforce.com", "clientId": "...", "clientSecret": "...", "username": "...", "password": "..." }
```

- The second form is the OAuth client credentials flow, the third the username-password flow. With either login, Untl gets a new access token by itself when the old one expires.
- `instanceUrl` must be the org's My Domain: `https://<name>.my.salesforce.com`, no port, no path.
- `{ "remove": true }` on either route disconnects it.
- Tokens are sealed like every other connection secret and are never returned by any route, the spec export included.
- Untl calls only `api.hubapi.com` and the My Domain host, over HTTPS, and never follows a redirect.

## 3. End an app when the deal closes

Deal ids are `hubspot:<deal id>` or `salesforce:<opportunity id>`.

**Deal picker:** `GET /api/crm/deals?q=north&provider=hubspot` (both optional). It returns `deals` with id, provider, name, stage, closed, won and amount, plus `errors` per provider. One CRM failing does not hide the other one's deals.

**Contacts for the share sheet:** `GET /api/crm/deals/{id}/contacts` returns the people on the deal, to fill the site sign-in email list so the right people at the prospect can open the POC.

**Set the end condition:** `POST /api/apps/{id}/until` with `{ "deal": "hubspot:123" }`, or `{ "deal": null }` to clear it. The reply is `{ "deal": {...}, "until": "Closed Won or Closed Lost" }`. A deal that is already closed is refused (400). A closed app is refused (409). The app keeps its own end time too; whichever comes first closes it.

**Status:** `GET /api/apps/{id}/deal` returns the deal with `stage`, `checkedAt`, `outcome` (`won`, `lost` or `null` while open) and `endedAt`. When the stage turns Closed Won or Closed Lost, Untl closes the app on the same path as a manual close and keeps a result row. Other stages never close it.

When the check runs:

- A private server checks every open app's deal every 5 minutes.
- Every server, the hosted one included, checks again when someone opens `GET /api/apps/{id}/deal` and the last check is older than a minute.

## 4. Usage feed

Untl records opens (a person opening again within 30 minutes counts once), saves and server actions for each app, on the share link and on the site sign-in. Site visitors show by email; share-link visitors show as "Link visitor".

`GET /api/apps/{id}/usage` returns:

```json
{ "app": "a1", "title": "POC: approval flow: Northwind",
  "summary": { "opens": 14, "saves": 3, "actions": 9, "people": 4,
    "peopleList": [{ "who": "ana@northwind.example", "opens": 6, "actions": 5, "saves": 1, "firstAt": 0, "lastAt": 0 }],
    "topActions": [{ "label": "Submit a request", "count": 5 }], "firstAt": 0, "lastAt": 0 },
  "events": [{ "at": 0, "who": "ana@northwind.example", "kind": "action", "label": "Submit a request" }] }
```

`events` is the latest 200, newest first. `kind` is `open`, `save` or `action`.

**Weekly digest data:** `GET /api/usage/digest?days=7` (1 to 31) gives totals and per-app rows for every app that was open during the window. Untl does not send the digest itself yet.

## 5. Push the result to the CRM

`POST /api/apps/{id}/crm/push` with `{ "note": "optional extra text, up to 2000 characters" }`.

Untl writes one note on the HubSpot deal (associated with the deal) or one completed Task on the Salesforce opportunity, with the app's status and usage:

```text
Untl POC: POC: approval flow: Northwind
Status: closed
Usage: 4 people, 14 opens, 9 actions, 3 saves.
Top actions: Submit a request (5), Approve a request (3).
Opened by: ana@northwind.example, Link visitor.
```

The reply is `{ "ok": true, "provider": "hubspot", "noteId": "...", "text": "..." }`. The result stays on the map: `GET /api/crm/results` lists every kept result, newest first, with `pushed: true` once sent. An app needs a deal set before it can push.

## 6. Promote to spec

`GET /api/apps/{id}/spec` gives the bundle as JSON; add `?download=1` for a file download (`<title>-spec.json`).

```json
{ "id": "a1", "format": "untl/spec-v1", "exportedAt": 0,
  "app": { "id": "a1", "title": "...", "createdAt": 0, "deadline": 0, "closedAt": 0 },
  "manifest": {
    "tables": ["records"],
    "bindings": [{ "table": "records", "object": "accounts", "access": "read" }],
    "actions": [{ "name": "approve_request", "label": "Approve a request", "who": "owner" }],
    "roles": [{ "role": "workspace", "who": "...", "can": [] }, { "role": "prospect", "who": "...", "can": [] }],
    "endCondition": { "deadline": 0, "deal": { "id": "hubspot:123", "provider": "hubspot", "name": "...", "until": "Closed Won or Closed Lost" } } },
  "spec": "# ...plain spec: what it does, who used it, usage numbers, the result...",
  "usage": { "people": 4, "opens": 14, "actions": 9, "saves": 3, "topActions": [], "peopleList": [] },
  "results": [],
  "reference": { "file": "app.untl.html", "text": "<!doctype html>..." },
  "note": "..." }
```

What it never holds: CRM tokens, connection secrets, the share key, saved rows (the app's data blocks are stripped from the reference build), and anything from another workspace. A final pass replaces every workspace secret it finds with `[removed]`.

For an engineering agent, start the MCP server with `node agent/untl.mjs mcp --deal` and call `untl_promote_spec` with the app id. It needs an agent token with app drafting turned on.

## Limits today

- On the hosted service there is no background loop, so a hosted app closes on the next view of its deal chip after the deal closes, not at the exact minute.
- Action labels live on the server for the POC starters. An app file cannot declare its own labels yet; other apps show a readable form of the action name.
- The digest is data only; no email goes out.
