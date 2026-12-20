# The app manifest (`untl.json`)

An app manifest is the app as code: one JSON file that names the app, its page,
the map objects and fields it reads, the actions it may call, who may sign in,
the row rule and the end condition. Untl validates it strictly, imports an app
from it, and exports it for any existing app.

- Import or review: `POST /api/import` (owner or builder). See [import.md](import.md).
- Export: `GET /api/apps/{id}/manifest` (any workspace member). Returns the
  canonical manifest of that app.

## Example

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

## JSON schema

The schema below is the contract. `src/manifest.rs` is the validator: unknown
keys, wrong types and values over the limits are refused with a plain message.

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "$id": "https://untl.fyi/schema/app-manifest-v1.json",
  "title": "Untl app manifest",
  "type": "object",
  "additionalProperties": false,
  "required": ["version", "name", "roles", "rowRule", "until"],
  "oneOf": [
    { "required": ["html"], "not": { "required": ["files"] } },
    { "required": ["files"], "not": { "required": ["html"] } }
  ],
  "properties": {
    "version": { "const": 1 },
    "name": { "type": "string", "minLength": 1, "maxLength": 120 },
    "html": {
      "type": "string",
      "maxLength": 1000000,
      "description": "A complete HTML document: starts with <!doctype html> or <html> and ends with </html>."
    },
    "files": {
      "type": "object",
      "minProperties": 1,
      "maxProperties": 64,
      "propertyNames": { "type": "string", "maxLength": 200 },
      "additionalProperties": { "type": "string" },
      "description": "Relative paths (html, htm, css, js, mjs, json, svg) to UTF-8 text. 1 MB in all. No .., leading /, backslash or control characters."
    },
    "entry": {
      "type": "string",
      "default": "index.html",
      "description": "Entry HTML path inside files. Only allowed with files."
    },
    "data": {
      "type": "array",
      "maxItems": 8,
      "description": "Map objects this app may read or write, and the fields it sees.",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["object", "fields"],
        "properties": {
          "object": { "type": "string", "pattern": "^[a-z][a-z0-9_]{0,31}$" },
          "fields": {
            "type": "array",
            "minItems": 1,
            "maxItems": 24,
            "uniqueItems": true,
            "items": { "type": "string", "pattern": "^(?!id$)[a-z][a-z0-9_]{0,31}$" }
          },
          "access": { "enum": ["read", "write"], "default": "read" }
        }
      }
    },
    "actions": {
      "type": "array",
      "maxItems": 8,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["name"],
        "properties": {
          "name": { "type": "string", "pattern": "^[a-z][a-z0-9_]{0,31}$" },
          "label": { "type": "string", "minLength": 1, "maxLength": 40, "default": "the action name" },
          "ownerOnly": { "type": "boolean", "default": false },
          "code": {
            "type": "string",
            "maxLength": 8000,
            "description": "Optional Untl action: a QuickJS server function (input, db). Runs sandboxed on the app's tables and bound map objects. No other server code is imported."
          }
        }
      }
    },
    "roles": {
      "type": "object",
      "additionalProperties": false,
      "required": ["signIn"],
      "properties": {
        "signIn": {
          "oneOf": [
            {
              "type": "object",
              "additionalProperties": false,
              "required": ["mode"],
              "properties": { "mode": { "const": "open" } }
            },
            {
              "type": "object",
              "additionalProperties": false,
              "required": ["mode", "domain"],
              "properties": {
                "mode": { "const": "domain" },
                "domain": { "type": "string", "maxLength": 253 }
              }
            },
            {
              "type": "object",
              "additionalProperties": false,
              "required": ["mode", "emails"],
              "properties": {
                "mode": { "const": "emails" },
                "emails": {
                  "type": "array",
                  "minItems": 1,
                  "maxItems": 200,
                  "items": { "type": "string", "format": "email" }
                }
              }
            }
          ]
        }
      }
    },
    "rowRule": {
      "oneOf": [
        { "type": "object", "additionalProperties": false, "required": ["mode"], "properties": { "mode": { "const": "all" } } },
        { "type": "object", "additionalProperties": false, "required": ["mode"], "properties": { "mode": { "const": "assigned" } } },
        {
          "type": "object",
          "additionalProperties": false,
          "required": ["mode", "field"],
          "properties": {
            "mode": { "const": "match" },
            "field": { "type": "string", "pattern": "^[a-z][a-z0-9_]{0,31}$" }
          }
        }
      ]
    },
    "until": {
      "type": "object",
      "additionalProperties": false,
      "required": ["kind", "at"],
      "properties": {
        "kind": { "const": "date" },
        "at": { "type": "integer", "minimum": 1, "description": "End time in milliseconds since 1970." }
      }
    }
  }
}
```

## Fields

| Key | Meaning |
| --- | --- |
| `version` | Always `1`. |
| `name` | App title, 1 to 120 characters of plain text. |
| `html` | The whole app page as one HTML document. The import step inlines local scripts and styles, maps simple browser storage calls to Untl shared state and lists calls to outside hosts as warnings. |
| `files` + `entry` | A small static site as text files. `entry` defaults to `index.html`. The import step bundles the files into one page. Use `html` when exporting an existing app. |
| `data` | Map object bindings. Each names the workspace map object, the fields this app sees, and `read` or `write` (default `read`). Table name in the app file is the object name. Fields are sorted in the canonical manifest. |
| `actions` | Named actions the app may call. `label` is shown to people. `code`, when present, is an Untl action: a QuickJS server function that runs in the sandbox on the app's tables and bound map objects, with `ownerOnly` for owner-only actions. An action without `code` is recorded in the manifest but cannot run. |
| `roles.signIn` | Who may sign in when the app is on its own domain: `open` (anyone with the email code), `domain` (one email domain), or `emails` (a listed set). Same shape as the own-domain sign-in plan. |
| `rowRule` | `all`: every signed-in user sees all rows. `assigned`: rows are projected per assigned person (the existing access plan). `match`: rows whose `field` equals the signed-in user's email. For `match`, `field` must be one of the bound objects' fields. |
| `until` | The end condition: `{"kind":"date","at":<milliseconds>}`. Import creates the app with this deadline (it must be in the future and within one year). |

## What export returns

`GET /api/apps/{id}/manifest` builds the manifest from the app's stored page,
its table bindings, its server functions and any manifest saved at import:

- `data` comes from the app's bound tables (object, fields, access).
- `actions` comes from the app's server functions, with labels kept from the
  manifest saved at import, plus label-only actions from that manifest.
- `roles`, `rowRule` and `until` come from the manifest saved at import, or
  from the app's own-domain sign-in plan, access plan and deadline.
- `html` is the app's guest page (without settings blocks).

Importing an exported manifest again gives the same bindings, actions, roles,
row rule and end condition.

## How the manifest is applied on import

- `html` (or `files`) becomes the app page. It runs in Untl's sandboxed frame
  with the same sign-in, share link, rows, map bindings, actions and deadline as
  any other app.
- `data` becomes the app's `tables` block: each entry declares `object` and the
  chosen `columns` (field types come from the workspace map object, or `text`
  for a new field). Shared objects must be switched on for the workspace. As
  with any new app, each binding starts with no access until an owner grants
  read or write on the Business map.
- `actions` with `code` become the app's `functions` block. The code is checked
  by the QuickJS sandbox before the app is created.
- `until` becomes the app's deadline.
- `roles.signIn` and `rowRule` are saved with the app manifest and returned by
  export. Sign-in is connected through the app's own domain, and the row rule
  is part of the app's contract.
- The row rule is applied as the app's own rule at import: `all` is Everyone,
  `match` is each person by their email on the named field, and `assigned`
  stays in the manifest for a cloud access plan. `GET /api/apps/{id}/rows` and
  View-as show it from the first call.
- An import that chose sign-in stays private: its share token is kept for the
  owner in Studio, but an anonymous guest opening `/a/<token>`,
  `/api/share/<token>...` or the live records route gets 410 until the owner
  publishes it with sign-in (an own domain with a sign-in plan).
