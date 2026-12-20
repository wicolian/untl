# Builder evaluation: after-r2

Method: 30 connected-map prompts through a local Untl server with Nexus Auto, project builder (/api/builds), one fresh workspace account, sample SaaS map (Accounts, Deals, Tickets, Usage) bound per prompt. Each app was launched and opened at 390x844 with agent-browser.

Checks (fixed before the first run):

- `mapBound`: The built source reads every bound map object with dataset("Name"), uses at least one of its fields, and does not hard-code sample row values.
- `noDeadButtons`: The existing source check finds no button without a working handler (honest.rs dead_buttons, ported here).
- `actionsAndTables`: src/untl.json declares at least one app table with columns and at least one action with a non-empty label.
- `emptyAndError`: The source renders an empty state (Empty from ui/empty) and an error state (ErrorState or role=alert).
- `phoneRenders`: At 390x844 the launched app renders text, has no uncaught error and no horizontal overflow in the app frame.
- `fastBuild`: The project builder finished in under 60 s without falling back to the one-page builder.

Summary: 25 of 30 prompts passed every check. Map 29, buttons 29, actions+tables 29, empty/error 29, phone 27, under 60 s 27. Median build 22000 ms.

| ID | Group | Prompt | Template | Map | Buttons | Actions+tables | Empty/error | Phone | Time (s) | Pass | Note |

| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| b01 | wedge | Usage dashboard for Acme's admins, ending w... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 24.8 | PASS | 13 calls, 2 builds |
| b02 | wedge | Approval flow for discount requests over 20% | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 9.7 | PASS | 3 calls, 1 builds |
| b03 | wedge | Integration preview showing Acme's tickets ... | Starting from the Jira integration preview template | ok | ok | ok | ok | ok | 11.1 | PASS | 4 calls, 1 builds |
| b04 | neighbour | Partner portal for our Q1 summit | Starting from the Partner portal template | ok | ok | ok | ok | ok | 12.9 | PASS | 5 calls, 1 builds |
| b05 | wedge | Renewal tracker for my book of accounts | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 21.3 | PASS | 7 calls, 1 builds |
| b06 | neighbour | Support ticket triage board for our custome... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 33.1 | PASS | 7 calls, 1 builds |
| b07 | wedge | Deal inspection workspace for a prospect ca... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 22.0 | PASS | 10 calls, 1 builds |
| b08 | wedge | Expansion planner showing which accounts ha... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 27.8 | PASS | 13 calls, 2 builds |
| b09 | neighbour | Customer onboarding tracker for new account... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 17.7 | PASS | 5 calls, 1 builds |
| b10 | wedge | QBR brief page for one account with usage, ... | Starting from the Usage dashboard template | ok | ok | ok | ok | FAIL: overflow 601 > 364 | 30.5 | FAIL | phoneRenders |
| b11 | wedge | At-risk account alerts for the renewal team | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 29.9 | PASS | 7 calls, 1 builds |
| b12 | neighbour | Deal registration portal for channel partners | Starting from the Partner portal template | ok | ok | ok | ok | ok | 10.3 | PASS | 3 calls, 1 builds |
| b13 | wedge | Show a customer success manager every open ... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 36.0 | PASS | 12 calls, 2 builds |
| b14 | wedge | Deal desk console: list deals by stage, fla... | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 15.3 | PASS | 5 calls, 1 builds |
| b15 | ops | Ops console to see weekly active users and ... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 37.5 | PASS | 11 calls, 3 builds |
| b16 | neighbour | Partner summit portal where partners regist... | Starting from the Partner portal template | ok | ok | ok | ok | ok | 34.0 | PASS | 14 calls, 3 builds |
| b17 | customer | Customer status page for each account showi... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 19.8 | PASS | 5 calls, 1 builds |
| b18 | ops | Internal tool for support leads to reassign... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 92.8 | FAIL | fastBuild |
| b19 | wedge | simple page for our sales team to submit di... | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 13.8 | PASS | 4 calls, 1 builds |
| b20 | wedge | renewal risk review - which accounts are re... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 21.6 | PASS | 6 calls, 1 builds |
| b21 | wedge | we need a little dashboard for the QBR with... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 23.2 | PASS | 6 calls, 1 builds |
| b22 | ops | Ticket escalation queue where agents mark a... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 48.4 | PASS | 16 calls, 2 builds |
| b23 | customer | Customer onboarding checklist app for new a... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 61.4 | FAIL | fastBuild |
| b24 | wedge | Usage alerts: list accounts where active us... | Starting from the Usage dashboard template | ok | ok | ok | ok | FAIL: app frame did not appear | 42.8 | FAIL | phoneRenders |
| b25 | wedge | Deal review approval workflow: reps submit ... | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 44.6 | PASS | 15 calls, 3 builds |
| b26 | customer | my accounts tickets in one place with filte... | Starting from the Renewal tracker template | ok | ok | ok | ok | ok | 20.0 | PASS | 10 calls, 1 builds |
| b27 | wedge | integration preview: show how tickets from ... | Starting from the Jira integration preview template | ok | ok | ok | ok | ok | 12.3 | PASS | 3 calls, 1 builds |
| b28 | neighbour | Event registration portal for our customer ... | Starting from the Partner portal template | FAIL: one-page fallback, no project files | FAIL: one-page fallback, no project files | FAIL: one-page fallback, no project files | FAIL: one-page fallback, no project files | FAIL: not launched | 72.8 | FAIL | one-page fallback: This is a simpler one-page version, because the project builder could not finish. |
| b29 | ops | Account health console for ops: health, sea... | Starting from the Usage dashboard template | ok | ok | ok | ok | ok | 12.8 | PASS | 3 calls, 1 builds |
| b30 | wedge | can you make an app where I pick a deal and... | Starting from the Discount approvals template | ok | ok | ok | ok | ok | 18.5 | PASS | 10 calls, 1 builds |

Tokens: 8550541. Cost: $1.117010. Builds (model loop builds): 42.
