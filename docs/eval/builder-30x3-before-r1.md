# Builder evaluation: before-r1

Method: 30 connected-map prompts through a local Untl server with Nexus Auto, project builder (/api/builds), one fresh workspace account, sample SaaS map (Accounts, Deals, Tickets, Usage) bound per prompt. Each app was launched and opened at 390x844 with agent-browser.

Checks (fixed before the first run):

- `mapBound`: The built source reads every bound map object with dataset("Name"), uses at least one of its fields, and does not hard-code sample row values.
- `noDeadButtons`: The existing source check finds no button without a working handler (honest.rs dead_buttons, ported here).
- `actionsAndTables`: src/untl.json declares at least one app table with columns and at least one action with a non-empty label.
- `emptyAndError`: The source renders an empty state (Empty from ui/empty) and an error state (ErrorState or role=alert).
- `phoneRenders`: At 390x844 the launched app renders text, has no uncaught error and no horizontal overflow in the app frame.
- `fastBuild`: The project builder finished in under 60 s without falling back to the one-page builder.

Summary: 21 of 30 prompts passed every check. Map 23, buttons 30, actions+tables 29, empty/error 30, phone 27, under 60 s 29. Median build 23288 ms.

| ID | Group | Prompt | Template | Map | Buttons | Actions+tables | Empty/error | Phone | Time (s) | Pass | Note |

| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| b01 | wedge | Usage dashboard for Acme's admins, ending w... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 16.8 | PASS | 6 calls, 1 builds |
| b02 | wedge | Approval flow for discount requests over 20% | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 7.2 | PASS | 3 calls, 1 builds |
| b03 | wedge | Integration preview showing Acme's tickets ... | Starting from the Jira integration preview template | FAIL: sample row values appear hard-coded: Acme Robotics | ok | ok | ok | ok | 11.9 | FAIL | mapBound |
| b04 | neighbour | Partner portal for our Q1 summit | Starting from the Partner portal template | ok | ok | ok | ok | ok | 14.2 | PASS | 6 calls, 1 builds |
| b05 | wedge | Renewal tracker for my book of accounts | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 14.9 | PASS | 6 calls, 2 builds |
| b06 | neighbour | Support ticket triage board for our custome... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 47.4 | PASS | 17 calls, 2 builds |
| b07 | wedge | Deal inspection workspace for a prospect ca... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 19.2 | PASS | 10 calls, 1 builds |
| b08 | wedge | Expansion planner showing which accounts ha... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 13.7 | PASS | 5 calls, 1 builds |
| b09 | neighbour | Customer onboarding tracker for new account... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 24.4 | PASS | 6 calls, 2 builds |
| b10 | wedge | QBR brief page for one account with usage, ... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 31.0 | PASS | 9 calls, 3 builds |
| b11 | wedge | At-risk account alerts for the renewal team | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 27.0 | PASS | 6 calls, 1 builds |
| b12 | neighbour | Deal registration portal for channel partners | Starting from the Partner portal template | FAIL: sample row values appear hard-coded: Acme Robotics, Acme Robotics expansion | ok | FAIL: no action with a label declared | ok | ok | 59.0 | FAIL | mapBound, actionsAndTables |
| b13 | wedge | Show a customer success manager every open ... | - | FAIL: sample row values appear hard-coded: Priya Nair | ok | ok | ok | ok | 43.3 | FAIL | mapBound |
| b14 | wedge | Deal desk console: list deals by stage, fla... | Starting from the Discount approvals template | FAIL: sample row values appear hard-coded: Negotiation, Qualification | ok | ok | ok | ok | 18.2 | FAIL | mapBound |
| b15 | ops | Ops console to see weekly active users and ... | - | ok | ok | ok | ok | ok | 48.5 | PASS | 14 calls, 3 builds |
| b16 | neighbour | Partner summit portal where partners regist... | Starting from the Partner portal template | ok | ok | ok | ok | ok | 25.2 | PASS | 11 calls, 3 builds |
| b17 | customer | Customer status page for each account showi... | - | FAIL: dataset("Accounts") is not called; dataset("Tickets") is not called; sample row values appear hard-coded: Priya Nair | ok | ok | ok | ok | 53.4 | FAIL | mapBound |
| b18 | ops | Internal tool for support leads to reassign... | - | FAIL: sample row values appear hard-coded: Priya Nair | ok | ok | ok | ok | 45.8 | FAIL | mapBound |
| b19 | wedge | simple page for our sales team to submit di... | Starting from the Discount approvals template | ok | ok | ok | ok | FAIL: blank page | 13.0 | FAIL | phoneRenders |
| b20 | wedge | renewal risk review - which accounts are re... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 23.3 | PASS | 7 calls, 2 builds |
| b21 | wedge | we need a little dashboard for the QBR with... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 21.8 | PASS | 6 calls, 2 builds |
| b22 | ops | Ticket escalation queue where agents mark a... | - | ok | ok | ok | ok | ok | 41.1 | PASS | 13 calls, 1 builds |
| b23 | customer | Customer onboarding checklist app for new a... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 29.0 | PASS | 11 calls, 1 builds |
| b24 | wedge | Usage alerts: list accounts where active us... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 15.0 | PASS | 3 calls, 1 builds |
| b25 | wedge | Deal review approval workflow: reps submit ... | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 18.0 | PASS | 8 calls, 2 builds |
| b26 | customer | my accounts tickets in one place with filte... | - | ok | ok | ok | ok | FAIL: overflow 400 > 364 | 60.1 | FAIL | fastBuild, phoneRenders |
| b27 | wedge | integration preview: show how tickets from ... | Starting from the Jira integration preview template | ok | ok | ok | ok | ok | 18.9 | PASS | 7 calls, 1 builds |
| b28 | neighbour | Event registration portal for our customer ... | Starting from the Partner portal template | ok | ok | ok | ok | ok | 28.3 | PASS | 12 calls, 2 builds |
| b29 | ops | Account health console for ops: health, sea... | - | FAIL: sample row values appear hard-coded: Priya Nair | ok | ok | ok | FAIL: overflow 376 > 364 | 31.7 | FAIL | mapBound, phoneRenders |
| b30 | wedge | can you make an app where I pick a deal and... | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 10.6 | PASS | 5 calls, 1 builds |

Tokens: 8973415. Cost: $1.067549. Builds (model loop builds): 57.
