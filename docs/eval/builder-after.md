# Builder evaluation: builder-after

Method: 12 connected-map prompts through a local Untl server with Nexus Auto, project builder (/api/builds), one fresh workspace account, sample SaaS map (Accounts, Deals, Tickets, Usage) bound per prompt. Each app was launched and opened at 390x844 with agent-browser.

Checks (fixed before the first run):

- `mapBound`: The built source reads every bound map object with dataset("Name"), uses at least one of its fields, and does not hard-code sample row values.
- `noDeadButtons`: The existing source check finds no button without a working handler (honest.rs dead_buttons, ported here).
- `actionsAndTables`: src/untl.json declares at least one app table with columns and at least one action with a non-empty label.
- `emptyAndError`: The source renders an empty state (Empty from ui/empty) and an error state (ErrorState or role=alert).
- `phoneRenders`: At 390x844 the launched app renders text, has no uncaught error and no horizontal overflow in the app frame.
- `fastBuild`: The project builder finished in under 60 s without falling back to the one-page builder.

Summary: 12 of 12 prompts passed every check. Map 12, buttons 12, actions+tables 12, empty/error 12, phone 12, under 60 s 12. Median build 17631 ms.

| ID | Group | Prompt | Template | Map | Buttons | Actions+tables | Empty/error | Phone | Time (s) | Pass | Note |

| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| b01 | wedge | Usage dashboard for Acme's admins, ending w... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 13.9 | PASS | 3 calls, 1 builds |
| b02 | wedge | Approval flow for discount requests over 20% | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 27.3 | PASS | 15 calls, 4 builds |
| b03 | wedge | Integration preview showing Acme's tickets ... | Starting from the Jira integration preview template | ok | ok | ok | ok | ok | 10.9 | PASS | 5 calls, 1 builds |
| b04 | neighbour | Partner portal for our Q1 summit | Starting from the Partner portal template | ok | ok | ok | ok | ok | 9.7 | PASS | 6 calls, 1 builds |
| b05 | wedge | Renewal tracker for my book of accounts | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 9.2 | PASS | 4 calls, 1 builds |
| b06 | neighbour | Support ticket triage board for our custome... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 32.7 | PASS | 12 calls, 2 builds |
| b07 | wedge | Deal inspection workspace for a prospect ca... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 20.7 | PASS | 8 calls, 2 builds |
| b08 | wedge | Expansion planner showing which accounts ha... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 44.9 | PASS | 8 calls, 1 builds |
| b09 | neighbour | Customer onboarding tracker for new account... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 17.6 | PASS | 8 calls, 1 builds |
| b10 | wedge | QBR brief page for one account with usage, ... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 26.2 | PASS | 11 calls, 2 builds |
| b11 | wedge | At-risk account alerts for the renewal team | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 20.2 | PASS | 6 calls, 2 builds |
| b12 | neighbour | Deal registration portal for channel partners | Starting from the Partner portal template | ok | ok | ok | ok | ok | 17.5 | PASS | 7 calls, 1 builds |

Tokens: 2358403. Cost: $0.282178. Builds (model loop builds): 19.
