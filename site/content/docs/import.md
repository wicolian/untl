# Import and the manifest

Untl can run an app built somewhere else: a Claude artifact or single HTML page, a Lovable or v0 zip export (built Vite/React output, or source with a built `dist/`), or a public GitHub repository from Codex. Untl reads it, proposes bindings to the workspace's map objects, shows them for confirmation, and creates an app that runs in Untl's runtime with sign-in, rows and an end time like any other app.

The contract between the app and Untl is the app manifest (`untl.json`).

## Flow

1. **Read the app.** `POST /api/import` with one source:
   - JSON `{"html": "<!doctype html>..."}` or a raw `text/html` body: a single HTML page or Claude artifact.
   - A raw `application/zip` body: a Lovable or v0 export. Untl finds `dist/index.html`, `build/index.html`, `index.html` or the shallowest `index.html` in the archive, strips a single common top folder, and inlines local scripts and stylesheets into one page.
   - JSON `{"github": "https://github.com/owner/repo"}` or `https://github.com/owner/repo/tree/<branch>`: a public repository. Untl downloads the tarball from `codeload.github.com` only, never another host and never following a redirect.
   - JSON `{"manifest": {...}}`: a manifest to review, or with `"confirm": true` to create the app directly.

   The reply is a proposal: a canonical manifest with the proposed `data` bindings (matched against the workspace's map objects by object name and field names), `warnings`, `rewrites` and `bindings` with the reason each was proposed.

2. **Confirm.** `POST /api/import` with `{"manifest": {...}, "confirm": true}`. The manifest is validated strictly and the app is created through the normal launch path: page, tables bound to map objects, Untl actions, deadline, share link and the workspace runtime. The reply is the app record with `manifest`, `warnings` and `rewrites`.

The Studio page **Import** walks through both steps.

## What is carried

| Input | Result |
| --- | --- |
| HTML, CSS, JS, small images and fonts | Inlined into one page for Untl's sandboxed frame (images and fonts as `data:` URIs, up to 2 MB). |
| Local `<script src>` and `<link rel="stylesheet">` | Inlined. A missing local asset is refused with the path named. |
| External scripts, stylesheets, images, fonts | Left out of the page with a warning naming the URL. |
| `fetch("https://...")`, `WebSocket`, `EventSource` to an outside host | Listed as a warning with the host. Untl blocks outside requests at runtime. |
| Supabase calls, IndexedDB | Listed as a warning. Use map objects and Untl shared state instead. |
| Simple `localStorage` / `sessionStorage` calls | Mapped to Untl shared state (`window.untl.state` and `window.untl.save`) when the key is a simple string literal. Other storage calls get a warning. |
| Server code | Not imported. A page with an `untl-server` block is refused. Untl actions (QuickJS server functions declared in the manifest) are the only server code an imported app can run. |

## Safety

- **Paths.** Zip and tarball entries with `..`, a leading `/`, a backslash, a colon or control characters are refused with the path named. Links in a zip or tarball are refused. Nothing is extracted to disk: files stay in memory.
- **Caps.** Zip upload 5 MB, 2,000 files, 20 MB unpacked, 5 MB per file. GitHub tarball 5 MB downloaded, same archive caps. Manifest `files` 64 files and 1 MB. The final page must fit Untl's launch limits: 300 KB page, 345 KB app file.
- **Network.** GitHub import builds the URL from `github.com/owner/repo[/tree/ref]` and only requests `https://codeload.github.com/...`, with a 20 second timeout, no redirects and a 5 MB cap. Any other address, scheme, port, userinfo or query is refused before a request is made.
- **Sandbox.** The page runs in the same sandboxed frame as every Untl app (inline script and style only, no network, no `eval`, no external frames).
- **Roles.** `POST /api/import` is a builder write: owners and builders may import, viewers get `403 ROLE_FORBIDDEN`. Map object access still starts at `none` until an owner grants it on the Business map; import never raises a grant.

## Examples

```sh
# Read a single HTML file and get the proposed manifest.
curl -sS -H 'content-type: text/html' --data-binary @app.html \
  https://your-untl.example/api/import

# Read a zip export.
curl -sS -H 'content-type: application/zip' --data-binary @export.zip \
  https://your-untl.example/api/import

# Read a public GitHub repo (Codex output).
curl -sS -H 'content-type: application/json' \
  -d '{"github":"https://github.com/owner/repo"}' \
  https://your-untl.example/api/import

# Export the manifest of an existing app.
curl -sS https://your-untl.example/api/apps/<id>/manifest
```

## The manifest (`untl.json`)

An app manifest is the app as code: one JSON file that names the app, its page, the map objects and fields it reads, the actions it may call, who may sign in, the row rule and the end condition. Untl validates it strictly, imports an app from it, and exports it for any existing app.

- Import or review: `POST /api/import` (owner or builder).
- Export: `GET /api/apps/{id}/manifest` (any workspace member). Returns the canonical manifest of that app.

### Example

```json
{
  "version": 1,
  "name": "Deal room",
  "html": "<!doctype html><html><head><title>Deal room</title></head><body><h1>Deal room</h1></body></html>",
  "data": [
    { "object": "customer", "fields": ["email", "name"], "access": "read" }
  ],
  "actions": [
    {
      "name": "log_call",
      "label": "Log a call",
      "ownerOnly": false,
      "code": "function (input, db) { return { ok: true }; }"
    }
  ],
  "roles": { "signIn": { "mode": "domain", "domain": "acme.test" } },
  "rowRule": { "mode": "match", "field": "email" },
  "until": { "kind": "date", "at": 1798761600000 }
}
```

### Fields

| Key | Meaning |
| --- | --- |
| `version` | Always `1`. |
| `name` | App title, 1 to 120 characters of plain text. |
| `html` | The whole app page as one HTML document. The import step inlines local scripts and styles, maps simple browser storage calls to Untl shared state and lists calls to outside hosts as warnings. |
| `files` + `entry` | A small static site as text files (html, htm, css, js, mjs, json, svg). `entry` defaults to `index.html`. Up to 64 files and 1 MB in all. No `..`, leading `/`, backslash or control characters. Use `html` when exporting an existing app. |
| `data` | Up to 8 map object bindings. Each names the workspace map object, the fields this app sees (up to 24), and `read` or `write` (default `read`). Table name in the app file is the object name. |
| `actions` | Up to 8 named actions. `label` is shown to people. `code`, when present, is an Untl action: a QuickJS server function that runs in the sandbox on the app's tables and bound map objects, with `ownerOnly` for owner-only actions. An action without `code` is recorded in the manifest but cannot run. |
| `roles.signIn` | Who may sign in when the app is on its own domain: `open` (anyone with the email code), `domain` (one email domain), or `emails` (a listed set, up to 200). |
| `rowRule` | `all`: every signed-in user sees all rows. `assigned`: rows are projected per assigned person. `match`: rows whose `field` equals the signed-in user's email. For `match`, `field` must be one of the bound objects' fields. |
| `until` | The end condition: `{"kind":"date","at":<milliseconds>}`. Import creates the app with this deadline (it must be in the future and within one year). |

Unknown keys, wrong types and values over the limits are refused with a plain message.

### What export returns

`GET /api/apps/{id}/manifest` builds the manifest from the app's stored page, its table bindings, its server functions and any manifest saved at import:

- `data` comes from the app's bound tables (object, fields, access).
- `actions` comes from the app's server functions, with labels kept from the manifest saved at import, plus label-only actions from that manifest.
- `roles`, `rowRule` and `until` come from the manifest saved at import, or from the app's own-domain sign-in plan, access plan and deadline.
- `html` is the app's guest page (without settings blocks).

Importing an exported manifest again gives the same bindings, actions, roles, row rule and end condition.

### How the manifest is applied on import

- `html` (or `files`) becomes the app page. It runs in Untl's sandboxed frame with the same sign-in, share link, rows, map bindings, actions and deadline as any other app.
- `data` becomes the app's `tables` block: each entry declares `object` and the chosen `columns` (field types come from the workspace map object, or `text` for a new field). Shared objects must be switched on for the workspace. As with any new app, each binding starts with no access until an owner grants read or write on the Business map.
- `actions` with `code` become the app's `functions` block. The code is checked by the QuickJS sandbox before the app is created.
- `until` becomes the app's deadline.
- `roles.signIn` and `rowRule` are saved with the app manifest and returned by export. Sign-in is connected through the app's own domain, and the row rule is part of the app's contract.
