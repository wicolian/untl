# Untl - HackerSquad submission

## Project overview

Untl lets a team describe a temporary web app, attach only the records it needs, try it, launch it with an end time, share one link and save the results. Reuse a working app as a skill without another model call.

- **User:** an operations, HR or field lead who needs a short-lived tool without engineering or a permanent seat. Participants open one link.
- **Problem:** small workflows end up in spreadsheets and chat threads. Forms can now close on a date, but they only collect answers. App builders make richer tools, but the apps are meant to stay, so someone has to close them, move the data out and clean up.
- **Approach:** Untl treats an app as temporary: describe it, optionally attach data, preview, set audience and end time, launch. At the deadline or close, guest access ends; results can be saved as data or the app as a skill. Builds show real stage, elapsed time and Cancel that keeps the prompt. After Generate, the preview checks the new app for about 0.4 s and Nexus fixes one fault once; in a test, 10 of 10 broken apps were found and 9 fixed, adding a median 2.0 s, and 0 of 50 normal builds needed it. After a revision, translation or repair, the owner compares and keeps the last 5 versions with a code change list. Eight ready-made apps open with no model call. Closed apps offer a readable results report (print or CSV), Run again with fields and audience prefilled, and search with Ask about these. Agent drafting is off by default; an agent can never launch, share, change access, close or delete an app.
- **Nexus and hosted allowance:** by default planner, generator, repair, layout, summary, question, search, translate and agent draft calls use Nexus Auto and return a receipt with model, tokens, wall time and cost when returned. Hosted: 5 Nexus Auto calls per demo workspace, 300 per UTC day across hosted workspaces, 20 per UTC day per signed-up account when enabled. The host key stays in SSM, never browser, Terraform, logs or Git. Saved skills, templates and Model keys need no Nexus call.

## Builders

Koushik Venkatesan, solo.

## Track

Startup.

## Coding agents

Codex and Claude built most of the runtime, design, source import and guest screens, with first drafts of core parts from a custom harness calling Fireworks Nexus Auto. Most of the final stretch was built by Claude Code agents routed through Nexus Auto, with Claude reviewing, correcting and merging. Codex built one group of changes in that stretch (#83 to #89): safer answers and downloads, delegated tasks, signed owner decisions and scoped agent tools.

## Model option

Nexus Auto (open + closed) picks the model by default and records it on the receipt. Model keys lets a user bring their own provider key and model, labelled as their own key. Optional private planning calls Claude and OpenAI with operator keys and Nexus Auto combines the result into an editable brief.

## AI-assistance disclosure

Most of the code was written by AI coding agents (Codex, Claude and agents on Nexus Auto), directed by Koushik. Tests and a live check ran with each change. Generated apps are measured in a real browser: with the current instructions 115 of 144 test runs (80%) passed every check, against 103 of 144 (72%) for the version before it and 44 of 72 (61%) at the start (docs/eval/README.md). We then found three mistakes in our own checker, such as typing plain words into an email field. The corrected checker passes 127 of the same 144 saved apps (88%), against 114 (79%) for the version before. We show both because the fix came after we had seen the results. Median generation time was 4.5 to 5.1 s and one app cost about $0.007. In the final stretch, counted on 17 December, the Nexus Auto build agents made 8,116 model calls and used 1,906 million tokens (1,879 million of them cached), all but 69 calls on `deepseek-v4p1-flash-1214-ultrafast`. Counted at the published standard price for that model this is about $12.15. The app's own generation and evaluation calls are extra.
