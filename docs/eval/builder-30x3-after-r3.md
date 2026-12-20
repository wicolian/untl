# Builder evaluation: after-r3

Method: 30 connected-map prompts through a local Untl server with Nexus Auto, project builder (/api/builds), one fresh workspace account, sample SaaS map (Accounts, Deals, Tickets, Usage) bound per prompt. Each app was launched and opened at 390x844 with agent-browser.

Checks (fixed before the first run):

- `mapBound`: The built source reads every bound map object with dataset("Name"), uses at least one of its fields, and does not hard-code sample row values.
- `noDeadButtons`: The existing source check finds no button without a working handler (honest.rs dead_buttons, ported here).
- `actionsAndTables`: src/untl.json declares at least one app table with columns and at least one action with a non-empty label.
- `emptyAndError`: The source renders an empty state (Empty from ui/empty) and an error state (ErrorState or role=alert).
- `phoneRenders`: At 390x844 the launched app renders text, has no uncaught error and no horizontal overflow in the app frame.
- `fastBuild`: The project builder finished in under 60 s without falling back to the one-page builder.

Summary: 29 of 30 prompts passed every check. Map 30, buttons 30, actions+tables 30, empty/error 30, phone 30, under 60 s 29. Median build 26462 ms.

| ID | Group | Prompt | Template | Map | Buttons | Actions+tables | Empty/error | Phone | Time (s) | Pass | Note |

| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| b01 | wedge | Usage dashboard for Acme's admins, ending w... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 24.3 | PASS | 8 calls, 1 builds |
| b02 | wedge | Approval flow for discount requests over 20% | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 19.8 | PASS | 8 calls, 2 builds |
| b03 | wedge | Integration preview showing Acme's tickets ... | Starting from the Jira integration preview template | ok | ok | ok | ok | ok | 17.3 | PASS | 4 calls, 1 builds |
| b04 | neighbour | Partner portal for our Q1 summit | Starting from the Partner portal template | ok | ok | ok | ok | ok | 18.6 | PASS | 10 calls, 2 builds |
| b05 | wedge | Renewal tracker for my book of accounts | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 21.6 | PASS | 6 calls, 1 builds |
| b06 | neighbour | Support ticket triage board for our custome... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 42.4 | PASS | 17 calls, 2 builds |
| b07 | wedge | Deal inspection workspace for a prospect ca... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 19.8 | PASS | 6 calls, 1 builds |
| b08 | wedge | Expansion planner showing which accounts ha... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 27.1 | PASS | 5 calls, 1 builds |
| b09 | neighbour | Customer onboarding tracker for new account... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 31.7 | PASS | 9 calls, 2 builds |
| b10 | wedge | QBR brief page for one account with usage, ... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 23.6 | PASS | 8 calls, 1 builds |
| b11 | wedge | At-risk account alerts for the renewal team | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 55.8 | PASS | 23 calls, 2 builds |
| b12 | neighbour | Deal registration portal for channel partners | Starting from the Partner portal template | ok | ok | ok | ok | ok | 61.0 | FAIL | fastBuild |
| b13 | wedge | Show a customer success manager every open ... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 45.2 | PASS | 12 calls, 3 builds |
| b14 | wedge | Deal desk console: list deals by stage, fla... | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 9.8 | PASS | 3 calls, 1 builds |
| b15 | ops | Ops console to see weekly active users and ... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 29.1 | PASS | 8 calls, 1 builds |
| b16 | neighbour | Partner summit portal where partners regist... | Starting from the Partner portal template | ok | ok | ok | ok | ok | 19.9 | PASS | 6 calls, 1 builds |
| b17 | customer | Customer status page for each account showi... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 28.1 | PASS | 10 calls, 1 builds |
| b18 | ops | Internal tool for support leads to reassign... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 34.7 | PASS | 7 calls, 1 builds |
| b19 | wedge | simple page for our sales team to submit di... | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 22.9 | PASS | 5 calls, 1 builds |
| b20 | wedge | renewal risk review - which accounts are re... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 28.4 | PASS | 10 calls, 2 builds |
| b21 | wedge | we need a little dashboard for the QBR with... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 14.6 | PASS | 3 calls, 1 builds |
| b22 | ops | Ticket escalation queue where agents mark a... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 22.4 | PASS | 6 calls, 2 builds |
| b23 | customer | Customer onboarding checklist app for new a... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 55.4 | PASS | 19 calls, 2 builds |
| b24 | wedge | Usage alerts: list accounts where active us... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 36.6 | PASS | 5 calls, 1 builds |
| b25 | wedge | Deal review approval workflow: reps submit ... | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 28.6 | PASS | 9 calls, 2 builds |
| b26 | customer | my accounts tickets in one place with filte... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 23.9 | PASS | 8 calls, 2 builds |
| b27 | wedge | integration preview: show how tickets from ... | Starting from the Jira integration preview template | ok | ok | ok | ok | ok | 25.3 | PASS | 11 calls, 1 builds |
| b28 | neighbour | Event registration portal for our customer ... | Starting from the Partner portal template | ok | ok | ok | ok | ok | 32.3 | PASS | 10 calls, 1 builds |
| b29 | ops | Account health console for ops: health, sea... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 33.4 | PASS | 10 calls, 1 builds |
| b30 | wedge | can you make an app where I pick a deal and... | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 26.5 | PASS | 12 calls, 1 builds |

Tokens: 8388422. Cost: $1.059695. Builds (model loop builds): 45.
