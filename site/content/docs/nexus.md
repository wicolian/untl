# Nexus and models

Untl builds and edits apps with a model. By default that model is Nexus Auto on Fireworks: Untl sends `model: "auto"` and Nexus picks the model for each call. You can also bring your own key.

## What runs through Nexus Auto

By default, every planner, generator, repair and layout call Untl makes at run time goes through Nexus Auto: planner and guided plan calls, app generation, repairs and component layout.

Each call returns a receipt with:

- the requested model (`auto`) and the model Nexus Auto picked, from the response `model` field;
- prompt and completion tokens;
- wall time in ms;
- whether it was an Ultra-fast model;
- the cost, as `costUsd`, when Fireworks returns `usage.cost`.

A receipt line looks like this:

```text
Nexus Auto → deepseek-v4p1-flash-1214-ultrafast · 4 replies · 65,241 reported tokens · 11.0 s
```

Studio shows the receipt beside the result. The **Nexus** screen keeps the last 50 receipts per workspace, newest first, with no prompt text and no data rows, plus totals: calls, tokens, models used and cost.

## The project builder

New apps on Nexus Auto, and every change to one, are built as a small React project (Vite, TypeScript, Tailwind, shadcn/ui).

- Nexus Auto works with tools: list, read, write and edit files, build, and finish. The build sandbox type-checks and builds the project. Build errors go back to Nexus Auto until the build passes.
- Steps, replies and time are capped: 24 replies and 150 seconds.
- The chat shows each step as it happens, then the summary, what was built, what the app cannot do and any connection it still needs. Stop ends the build and keeps the last version.
- Each finished turn is one project version: the built page and its source files.
- Before finish, Untl checks the source for buttons that do nothing, network or browser storage calls, "coming soon" text and missing connections, and sends the list back once or twice.
- If the project builder cannot run, the one-page builder makes a simpler version and the chat says so.

## First-seconds check and automatic fix

After Generate, the preview frame checks the first seconds for a script error, an unhandled rejection, a blank page and sideways overflow at 390 px. One failed check sends the exact error and source through the repair path once. A second failure shows **Fix with Nexus**. The automatic fix runs only when the build used Nexus Auto.

## Other Nexus steps

| Step | What is sent | What the receipt shows |
| --- | --- | --- |
| Generate app (project builder) | Prompt, approved dataset names, fields, counts, relationships. No rows. Build errors go back until the build passes. | Nexus Auto, model, replies, tokens, wall time, cost if returned. |
| Revise, Translate, Component layout | App or layout request, attached data structure, change request. | Same fields. |
| Fix with Nexus, automatic fix after Generate | Error and current source. The reply is small exact edits. | Same fields. Both receipts shown when the fix succeeds. |
| Summarize results, Ask about these results | Title, fields, up to 200 result rows, one question up to 300 characters. | Same fields, saved with the app. |
| Search past results, Ask about these | Query and the top matching closed-app rows, up to 200. | Same fields. Names the apps used. |
| Agent draft | Prompt from an agent with the drafting permission. | Same fields. |

## Retries

Every Nexus Auto call retries once after a short wait on a timeout, a connection error, or a 429 or 5xx answer. Then Studio shows one plain busy line. App generation also checks the reply. If a check fails, Untl asks once more with the exact reason.

## Bring your own key

**Model keys** lets a person use their own OpenAI, Anthropic, Google Gemini, OpenRouter, Fireworks or Vercel AI Gateway key and model.

- The key stays in memory in the open tab until it is forgotten, the person signs out, or the page reloads.
- Each model call passes the key through the server to the chosen provider.
- Receipts say "Your ... key", not Nexus. A cost shows only when the provider returns one. No price is estimated.
- A local key overrides Nexus for custom apps.

## Allowances

| Where | Allowance |
| --- | --- |
| Local or self-hosted server | `UNTL_PLAN_LIMIT` generation attempts per process. Default 20 (Compose and Helm set 200). A restart resets it. Not a dollar limit. |
| Hosted demo workspace | 5 Nexus Auto generations (50 until 20 Jan 2027 UTC). Planning returns its slot and still counts toward the shared daily limit. |
| Hosted signed-up account | 20 Nexus Auto calls per UTC day. |
| Whole hosted site | 300 Nexus Auto calls per UTC day. |
| Hosted concurrency | 5 Nexus builds at once per workspace. |

At a limit, templates, saved skills and Model keys still work. One build counts as one Nexus Auto call in the allowance.

## Settings

| Setting | Value |
| --- | --- |
| Default model | Nexus Auto. The receipt names the model Nexus chose, usually `deepseek-v4p1-flash-1214-ultrafast`. |
| `UNTL_FIREWORKS_KEY` | Turns on Nexus Auto on a local or self-hosted server. Keep it in a secret store. |
| `UNTL_PLAN_LIMIT` | Nexus generation attempts per process. |
