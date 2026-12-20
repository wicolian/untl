# Builder evaluation: before-nt-r3

Method: 33 connected-map prompts through a local Untl server with Nexus Auto, project builder (/api/builds), one fresh workspace account, sample SaaS map (Accounts, Deals, Tickets, Usage) bound per prompt. Each app was launched and opened at 390x844 with agent-browser.

Checks (fixed before the first run):

- `mapBound`: The built source reads every bound map object with dataset("Name"), uses at least one of its fields, and does not hard-code sample row values.
- `noDeadButtons`: The existing source check finds no button without a working handler (honest.rs dead_buttons, ported here).
- `actionsAndTables`: src/untl.json declares at least one app table with columns and at least one action with a non-empty label.
- `emptyAndError`: The source renders an empty state (Empty from ui/empty) and an error state (ErrorState or role=alert).
- `phoneRenders`: At 390x844 the launched app renders text, has no uncaught error and no horizontal overflow in the app frame.
- `fastBuild`: The project builder finished in under 60 s without falling back to the one-page builder.

Summary: 3 of 3 prompts passed every check. Map 3, buttons 3, actions+tables 3, empty/error 3, phone 3, under 60 s 3. Median build 41932 ms.

| ID | Group | Prompt | Template | Map | Buttons | Actions+tables | Empty/error | Phone | Time (s) | Pass | Note |

| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| b31 | nontemplate | Check-in desk app for our conference: mark ... | - | ok | ok | ok | ok | ok | 53.9 | PASS | 17 calls, 3 builds |
| b32 | nontemplate | Field service visit log: technicians pick a... | - | ok | ok | ok | ok | ok | 35.5 | PASS | 11 calls, 2 builds |
| b33 | nontemplate | Warehouse return request form: pick an orde... | - | ok | ok | ok | ok | ok | 41.9 | PASS | 16 calls, 2 builds |

Tokens: 1093084. Cost: $0.139278. Builds (model loop builds): 7.
