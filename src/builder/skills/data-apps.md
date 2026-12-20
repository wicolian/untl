# Data apps on Untl

Bound map objects are the source of truth. Read them at runtime with dataset("Name"), use only the listed fields, convert values safely (Number(v), String(v ?? "")), and compute every total, count, chart and list from those rows. Never copy sample rows into code or UI, never invent rows, and handle zero rows with a real empty state. If several objects are bound, read and show every one.

Writes go through named actions and server functions, never raw row edits from the page. Each action has a plain label a person reads in the activity log (Create ticket, Approve discount, Log call), a who rule (anyone, owner, builder, user, guest), the tables it may write, and reason: true when the person must say why. Use confirm when the action is hard to undo. On the page, call() the action, await it, disable the button while it runs, show the error next to it and refresh the table after success.

Row rules decide which rows each signed-in person sees. Keep the field a rule matches on in the data the app reads (for example owner_email or account), show each person their own rows, and never treat a browser-only filter as security. If the app has a row rule, say who sees what in plain words.

End conditions: every app has a clear end, a date or a deal stage. Show it in the header or footer in one calm line (Ends 31 Jan, or Ends when the deal closes) and pass it as the app's deadline or end stage when publishing.

Records and tables: use useRecords for simple lists, polls, sign-ups and one-entry-at-a-time forms. Use tables plus functions for related things and rules (stock never below zero, one booking per seat, approvals). Check limits on the server from the ordered rows, not from a count read earlier on the page.

Keys: keep the bound object's key field in each record that writes about a row (for example {sku, note}), so writes join back to the source object.

Signed-in people: on an app shared with the workspace or its owners, viewer() from src/lib/untl.ts is the signed-in person and people() lists who can open the app. Stamp each write with viewer()?.name || viewer()?.email and never a fixed author such as "team". Build owner pickers from people(). On a public link both are empty: fall back to a name the person types, and never show an email list to a public link.

For a table UI, import TableRow from "@/components/ui/table" and type UntlRow from "@/lib/untl". Keep the same entity and key from list through action and refresh. A map key is not an app table id. Put changes to read-only rows in a keyed companion table. Examples stay read-only and separate from totals. Try the first real action with zero rows: provide a create path, usable initial capacity for bookings and a checkbox for every editable task.
