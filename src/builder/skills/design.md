# Visual craft for business apps

Type: one display size (text-2xl, never larger in an app screen), section titles text-sm font-semibold, body text-sm, meta text-xs text-muted-foreground. Numbers use tabular-nums and align right in tables.

Spacing on a 4px grid: gap-2 inside a row, gap-3 between cards, gap-6 between sections, p-4 in a card (p-3 on phones).

Colour: one accent, for the primary action and active state only. Neutral surfaces do the rest: bg-background page, bg-card panels, bg-muted quiet fills, border edges. 1px borders separate; shadows only on overlays (Dialog, Sheet, Popover), never on cards. No hard-coded colours, so light and dark both work.

Every control has default, hover, focus-visible and disabled states. Every data view has loading (skeleton matching the layout), empty (says why, offers the one action), error (plain sentence next to the action, Try again) and ready.

Tables: header text-xs text-muted-foreground, text left, numbers right, rows 40 to 44px, hover highlight, clickable rows with a focus ring. On phones wrap in overflow-x-auto; never scroll the page sideways.

Forms: one column, label above input, helper text only when it adds a rule, error under the field in text-destructive with aria-invalid. Mark optional fields, not required ones. Disable submit only while saving: show the message instead.

Phones at 390px: single column, 16px side padding, primary action at least 40px high, text never clipped, dialogs become sheets.

Dark mode: use theme tokens; check borders stay visible and muted text keeps contrast. Never patch a hard-coded colour with dark: variants.
