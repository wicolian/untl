# Editing the map as a graph, and the Flow view

The Business map opens as a list. The **Graph** toggle opens the same objects as
a node canvas that the owner and builders can edit. Each app's **Contract** panel
opens a read-only Flow view: the app's manifest and contract as a column of
blocks, in order.

## Graph editor

Who edits: owners and builders. Viewers read the map, select nodes, open links
from the side panel and press Enter to open an object; every edit control is
hidden and every edit route returns 403 `ROLE_FORBIDDEN` (see `docs/roles.md`
and `src/members.rs` `BUILDER_WRITES`).

What the owner or builder can do in the Graph view:

| Edit | How | Route |
|---|---|---|
| Move a node | Drag it. Positions save when the drag ends. | `POST /api/map/layout` |
| Link two connected lists | Drag from a field on one list card to another list card, or use **Add a field mapping** in the side panel. The match preview (`N of M match`) is live, and the link saves through the existing edges API. | `POST /api/map/link/preview`, `POST /api/edges` |
| Rename an object | Select a connected list, choose **Rename object**. App tables and shared map objects take their name from the app file, so the panel says so instead of renaming them here. | `POST /api/map/rename` |
| Remove a link | Pick a list link in the side panel and confirm **Remove link**. Both lists stay. | `POST /api/edges/{id}/remove` |
| Open a node | Double-click it, press Enter while it is focused, or choose **Open** in the side panel. | |

Keyboard: Tab focuses nodes on the canvas. Arrow keys move focus to the nearest
node in that direction (by position), Enter opens the focused node, and the side
panel lists every link as a focusable row.

### Link preview

`POST /api/map/link/preview` takes the same body as `POST /api/edges`:
`{ fromId, fromField, toId, toField }`. It checks the same rules (the source
field exists, the target field is the target list's unique key) and answers
`{ "match": N, "total": M, "line": "N of M match" }`, counted the same way as
the map's one-click link (`links.ts` `matchLine`): records of the source list
whose field is not blank and whose text value is found in the target list's key
values. It never writes anything. The graph uses it for the drag preview and the
field mapping form, so the count shown before saving is the count the server
computes.

### Layout

Node positions are saved per workspace in `map_layout(owner, body, updated)` and
returned as `layout` from `GET /api/map`: a map of node id to `{ x, y }`. Nodes
without a saved position keep the computed column layout. An edge with a moved
end routes between its handles; the rest keep the column lanes. Positions are
bounded (500 nodes, coordinates within 10,000) and invalid positions are
refused with 400.

### Rename rules

- Only connected lists (`list/{id}`) are renamed here: the list's name and its
  stored body both change, and another list cannot take a name in use (409).
- Names follow the same rules as list names in `context.rs` (`safe_name`), 1 to
  80 characters.
- App tables and shared map objects answer 400: their names come from the app
  file that declares them.

## Flow view

Open it with **See the flow** in an app's Contract panel. It is read-only and
derived from the same server facts the Contract shows (`/api/map`,
`/api/apps/{id}/rows`, the app's manifest), never from a second source.

The blocks, in order:

1. **When** - who signs in (from the app's access plan, site or link).
2. **Read** - each connected list the app reads, with its fields, and each
   shared map object it is bound to (with its access level).
3. **Pull** - each feed from a source.
4. **Who sees what** - the row rule as one sentence.
5. **Show** - the dashboard and the app's own tables.
6. **Action** / **Write back** - each write action, marked `asks first` when it
   waits for the owner's confirm, and a write-back block for each connector
   write.
7. **Run** - each server function, marked `owner only` when it is.
8. **Until** - the end date, or when it ended.

Every block links to where that part is edited: the Access sheet for who signs
in, rows and the end date; the map object page for reads and shared objects;
Connections for feeds; the preview tab for the dashboard; the code tab for
actions, functions and write-backs.

## Files

- `src/map.rs` - layout, rename and link preview routes; `layout` in `/api/map`.
- `src/members.rs` - the three edit routes in `BUILDER_WRITES`.
- `web/src/MapGraph.tsx` - graph editor canvas, keyboard focus and side panel.
- `web/src/FlowView.tsx` - the Flow view dialog and `flowBlocks`.
- `web/src/editor/Contract.tsx` - the **See the flow** entry and data passed in.
