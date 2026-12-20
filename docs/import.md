# Import an app

Untl can run an app built somewhere else: a Claude artifact or single HTML
page, a Lovable or v0 zip export (built Vite/React output, or source with a
built `dist/`), or a public GitHub repository from Codex. Untl reads it,
proposes bindings to the workspace's map objects, shows them for confirmation,
and creates an app that runs in Untl's runtime with sign-in, rows and an end
time like any other app.

The contract between the app and Untl is the [app manifest](manifest.md)
(`untl.json`).

## Flow

1. **Read the app.** `POST /api/import` with one source:
   - JSON `{"html": "<!doctype html>..."}` or a raw `text/html` body: a single
     HTML page or Claude artifact.
   - A raw `application/zip` body: a Lovable or v0 export. Untl finds
     `dist/index.html`, `build/index.html`, `index.html` or the shallowest
     `index.html` in the archive, strips a single common top folder, and inlines
     local scripts and stylesheets into one page.
   - JSON `{"github": "https://github.com/owner/repo"}` or
     `https://github.com/owner/repo/tree/<branch>`: a public repository. Untl
     downloads the tarball from `codeload.github.com` only, never another host
     and never following a redirect.
   - JSON `{"manifest": {...}}`: a manifest to review, or with `"confirm": true`
     to create the app directly.

   The reply is a proposal: a canonical manifest with the proposed `data`
   bindings (matched against the workspace's map objects by object name and
   field names), `warnings`, `rewrites` and `bindings` with the reason each was
   proposed.

2. **Confirm.** `POST /api/import` with `{"manifest": {...}, "confirm": true}`.
   The manifest is validated strictly and the app is created through the normal
   launch path: page, tables bound to map objects, Untl actions, deadline,
   share link and the workspace runtime. The reply is the app record with
   `manifest`, `warnings` and `rewrites`.

The Studio page **Import** (`web/src/Import.tsx`) walks through both steps.

## What is carried

| Input | Result |
| --- | --- |
| HTML, CSS, JS, small images and fonts | Inlined into one page for Untl's sandboxed frame (images and fonts as `data:` URIs, up to 2 MB). |
| Local `<script src>` and `<link rel="stylesheet">` | Inlined. A missing local asset is refused with the path named. |
| External scripts, stylesheets, images, fonts | Left out of the page with a warning naming the URL. |
| `fetch("https://...")`, `WebSocket`, `EventSource` to an outside host | Listed as a warning with the host. Untl blocks outside requests at runtime. |
| Supabase calls, IndexedDB | Listed as a warning. Use map objects and Untl shared state instead. |
| Simple `localStorage` / `sessionStorage` calls | Mapped to Untl shared state (`window.untl.state` and `window.untl.save`) when the key is a simple string literal: `getItem('key')`, `setItem('key', value)` with one simple value, `removeItem('key')`. Other storage calls get a warning. |
| Server code | Not imported. A page with an `untl-server` block is refused. Untl actions (QuickJS server functions declared in the manifest) are the only server code an imported app can run. |

## Safety

- **Paths.** Zip and tarball entries with `..`, a leading `/`, a backslash, a
  colon or control characters are refused with the path named. Links in a zip
  or tarball are refused. Nothing is extracted to disk: files stay in memory.
- **Caps.** Zip upload 5 MB, 2,000 files, 20 MB unpacked, 5 MB per file.
  GitHub tarball 5 MB downloaded, same archive caps. Manifest `files` 64 files
  and 1 MB. The final page must fit Untl's launch limits: 300 KB page, 345 KB
  app file.
- **Network.** GitHub import builds the URL from `github.com/owner/repo[/tree/ref]`
  and only requests `https://codeload.github.com/...`, with a 20 second timeout,
  no redirects and a 5 MB cap. Any other address, scheme, port, userinfo or
  query is refused before a request is made.
- **Sandbox.** The page runs in the same sandboxed frame as every Untl app
  (inline script and style only, no network, no `eval`, no external frames).
- **Roles.** `POST /api/import` is a builder write: owners and builders may
  import, viewers get `403 ROLE_FORBIDDEN`. Map object access still starts at
  `none` until an owner grants it on the Business map; import never raises a
  grant.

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
