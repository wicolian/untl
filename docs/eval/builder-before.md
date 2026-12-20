# Builder evaluation: builder-before

Method: 12 connected-map prompts through a local Untl server with Nexus Auto, project builder (/api/builds), one fresh workspace account, sample SaaS map (Accounts, Deals, Tickets, Usage) bound per prompt. Each app was launched and opened at 390x844 with agent-browser.

Checks (fixed before the first run):

- `mapBound`: The built source reads every bound map object with dataset("Name"), uses at least one of its fields, and does not hard-code sample row values.
- `noDeadButtons`: The existing source check finds no button without a working handler (honest.rs dead_buttons, ported here).
- `actionsAndTables`: src/untl.json declares at least one app table with columns and at least one action with a non-empty label.
- `emptyAndError`: The source renders an empty state (Empty from ui/empty) and an error state (ErrorState or role=alert).
- `phoneRenders`: At 390x844 the launched app renders text, has no uncaught error and no horizontal overflow in the app frame.
- `fastBuild`: The project builder finished in under 60 s without falling back to the one-page builder.

Summary: 0 of 12 prompts passed every check. Map 12, buttons 12, actions+tables 0, empty/error 10, phone 11, under 60 s 11. Median build 36331 ms.

| ID | Group | Prompt | Template | Map | Buttons | Actions+tables | Empty/error | Phone | Time (s) | Pass | Note |

| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| b01 | wedge | Usage dashboard for Acme's admins, ending w... | - | ok | ok | FAIL: no table with columns declared; no action with a label declared | FAIL: no error state | ok | 23.6 | FAIL | actionsAndTables, emptyAndError |
| b02 | wedge | Approval flow for discount requests over 20% | - | ok | ok | FAIL: no action with a label declared | ok | ok | 21.8 | FAIL | actionsAndTables |
| b03 | wedge | Integration preview showing Acme's tickets ... | - | ok | ok | FAIL: no table with columns declared | ok | ok | 64.1 | FAIL | actionsAndTables, fastBuild |
| b04 | neighbour | Partner portal for our Q1 summit | - | ok | ok | FAIL: no action with a label declared | ok | ok | 36.3 | FAIL | actionsAndTables |
| b05 | wedge | Renewal tracker for my book of accounts | - | ok | ok | FAIL: no table with columns declared; no action with a label declared | ok | ok | 26.7 | FAIL | actionsAndTables |
| b06 | neighbour | Support ticket triage board for our custome... | - | ok | ok | FAIL: no table with columns declared; no action with a label declared | ok | ok | 46.0 | FAIL | actionsAndTables |
| b07 | wedge | Deal inspection workspace for a prospect ca... | - | ok | ok | FAIL: no table with columns declared; no action with a label declared | FAIL: no error state | ok | 22.4 | FAIL | actionsAndTables, emptyAndError |
| b08 | wedge | Expansion planner showing which accounts ha... | - | ok | ok | FAIL: no table with columns declared; no action with a label declared | ok | ok | 37.9 | FAIL | actionsAndTables |
| b09 | neighbour | Customer onboarding tracker for new account... | - | ok | ok | FAIL: no table with columns declared; no action with a label declared | ok | ok | 44.2 | FAIL | actionsAndTables |
| b10 | wedge | QBR brief page for one account with usage, ... | - | ok | ok | FAIL: no table with columns declared; no action with a label declared | ok | FAIL: overflow 642 > 368 | 19.3 | FAIL | actionsAndTables, phoneRenders |
| b11 | wedge | At-risk account alerts for the renewal team | - | ok | ok | FAIL: no table with columns declared; no action with a label declared | ok | ok | 41.8 | FAIL | actionsAndTables |
| b12 | neighbour | Deal registration portal for channel partners | - | ok | ok | FAIL: no action with a label declared | ok | ok | 46.0 | FAIL | actionsAndTables |

Tokens: 3723513. Cost: $0.660908. Builds (model loop builds): 15.
