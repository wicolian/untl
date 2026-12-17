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

Coding agents were used throughout: Codex and Claude assisted with the runtime, design, source import, guest screens, integrations, corrections and verification, and earlier implementation drafts were generated through Fireworks Nexus Auto. The final hackathon work (the Nexus receipts, the hosted demo allowance and these docs) was built by a Claude Code agent routed only through Nexus Auto, which served open-weight models on Fireworks (about 230 calls for the Nexus receipts and the hosted demo allowance, all on `deepseek-v4p1-flash-1214-ultrafast`).

## Model option

Nexus Auto open + closed. By default, every planner, generator, repair and layout call asks Nexus Auto to choose the model; the receipt records the model it picked. **Model keys** lets a user bring their own provider key and model, labelled as the user's own key rather than Nexus. The optional private planning advisor calls Claude and OpenAI with operator keys, and Nexus Auto combines the result into an editable brief.

## AI-assistance disclosure

Most of the application was written with AI coding agents (Codex, Claude and Fireworks Nexus Auto) working under human direction and review; the final receipts, hosted allowance and documentation work was done by a Claude Code agent routed through Nexus Auto. Verification (tests, clippy, web build and browser checks) was run as part of each change. The Nexus usage figures left as `<!-- fill from dashboard -->` in the README come from the Fireworks Nexus dashboard and were not estimated.
