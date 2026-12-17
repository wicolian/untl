# Untl — HackerSquad submission

## Project overview

**Untl** lets a team describe a temporary web app, attach only the records it needs, try it, launch it with an end time, share one link and save the results. A working app can be reused as a skill without generating it again.

- **User:** an operations, HR or field lead who needs a short-lived tool (a writing timer, a seat booking, a stock count, a review queue) without asking engineering for a project or buying a permanent SaaS seat. The people using it are participants who open one link for the length of the job.
- **Problem:** small temporary workflows end up in spreadsheets, chat threads and ad-hoc forms. General app builders produce apps that live forever, with no deadline, no clean close and no reuse, and they rarely show which model actually answered or what a call cost. Teams also cannot hand a judge or a colleague a demo of an AI builder without exposing a paid API key.
- **Approach:** Untl treats an app as temporary by design. You describe it, optionally attach a dataset or connect a record source, preview it, set an audience and an end time, and launch. At the deadline (or when the owner closes it) guest access ends and the results can be saved as data or the app as a skill. By default, every planner, generator, repair and layout call goes through Fireworks Nexus Auto and returns a receipt: the model Nexus picked, tokens, wall time and whether it was an Ultra-fast model, shown in Studio and kept on a Nexus screen. The hosted demo at [demo.untl.fyi](https://demo.untl.fyi/) lets anyone try Nexus Auto with a durable allowance (5 generations per demo workspace, 150 calls per UTC day across hosted workspaces) while the host key stays in SSM and never reaches the browser, Terraform state, logs or Git. Apps that need no model call — saved skills, templates and a bring-your-own-key option — keep working when the allowance is spent.

## Builders

Koushik Venkatesan, solo.

## Track

Startup.

## Coding agents

Coding agents were used throughout: Codex and Claude assisted with the runtime, design, source import, guest screens, integrations, corrections and verification, and earlier implementation drafts were generated through Fireworks Nexus Auto. The final stretch (rounds 1 to 4: the Nexus receipts, hosted demo allowance and docs; cost on receipts, Summarize results, Fix with Nexus, starter prompts and the demo smoke test; Ask about these results, Translate and the per-account allowance; and Nexus retry plus judge path polish) was built by a Claude Code agent routed only through Nexus Auto, which served open-weight models on Fireworks: about 1,000 calls, all routed to `deepseek-v4p1-flash-1214-ultrafast`. The Nexus dashboard shows 71.89M tokens for Dec 16 to 17 across all Nexus use, and the Pro pass meter reads under 1% used.

Round 2 features: real cost from `usage.cost` on every Nexus receipt and in the Nexus totals; **Summarize results** on the owner view, which sends the app title, field names and up to 200 result rows to Nexus Auto and saves the summary with the app; **Fix with Nexus**, which offers a one-click repair when the live preview throws a JavaScript error; three one-click starter prompts on **New app** for a new user; and `scripts/smoke-demo.mjs`, a dependency-free script that runs the judge path against a base URL and prints one timed line per step.

Round 3 features: **Ask about these results** under the saved summary, which sends one question (up to 300 characters) with the same capped result rows to Nexus Auto and keeps the last three answers with the app; a **Translate** menu under **Revise** with Tamil, Hindi, Spanish and French, which sends the existing revision request through Nexus Auto and shows the receipt; and a per-account allowance on the hosted server, 20 Nexus Auto calls per signed-up account per UTC day alongside the shared 150-call daily ceiling, with the same plain notice and no-model options when it is reached.

Round 4 features: every Nexus Auto call retries once after a short wait on a timeout, connection error or 429/5xx and then shows one plain busy line while keeping the user's draft, prompt and results; and the judge path and round 2 and 3 features were walked at desktop and phone widths and polished in the UI.

## Model option

Nexus Auto open + closed. By default, every planner, generator, repair and layout call asks Nexus Auto to choose the model; the receipt records the model it picked. **Model keys** lets a user bring their own provider key and model, labelled as the user's own key rather than Nexus. The optional private planning advisor calls Claude and OpenAI with operator keys, and Nexus Auto combines the result into an editable brief.

## AI-assistance disclosure

Most of the application was written with AI coding agents (Codex, Claude and Fireworks Nexus Auto) working under human direction and review; the final stretch (receipts, hosted allowance, docs and rounds 2 to 4) was done by a Claude Code agent routed through Nexus Auto. Verification (tests, clippy, web build and browser checks) was run as part of each change. The token total and the pass meter come from the Fireworks Nexus dashboard; the call count comes from the agent's session logs. None were estimated.
