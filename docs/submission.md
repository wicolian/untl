# Untl - HackerSquad submission

## Project overview

Untl lets a team describe a temporary web app, attach only needed records, try it, launch with an end time, share one link and save results; reuse an app as a skill without a model call.

- **User:** an operations, HR or field lead who needs a short-lived tool without engineering or a permanent seat; participants open a link.
- **Problem:** small workflows end up in spreadsheets and chat; general app builders make apps that live forever, with no deadline, close or reuse, and rarely show model or cost.
- **Approach:** Untl treats an app as temporary: describe, optionally attach data, preview, set audience and end time, launch. At deadline or close, guest access ends; results save as data or the app as a skill. Builds show real stage, elapsed time and Cancel, keeping the prompt. After Generate, the preview checks the app and fixes one fault for Nexus builds (10 of 10 broken apps found, 9 fixed, median 2.0 s added, about 0.4 s for a good app; 0 of 50 normal builds needed it). After a revision, translation or repair, the owner compares and keeps the last 5 versions with a code change list. Eight ready-made apps open without a model call. Closed apps offer a readable results report (print or CSV), Run again with fields and audience prefilled, and search with Ask about these. Agent drafting is off by default; an agent cannot launch, share, change access, close or delete apps.
- **Nexus and hosted allowance:** by default planner, generator, repair, layout, summary, question, search, translate and agent draft calls use Nexus Auto with a receipt showing model, tokens, wall time and cost when returned. Hosted: 5 Nexus Auto calls per demo workspace, 150 per UTC day across hosted workspaces, 20 per signed-up account per day when enabled. The host key stays in SSM, never browser, Terraform, logs or Git; saved skills, templates and Model keys need no Nexus call.

## Builders

Koushik Venkatesan, solo.

## Track

Startup.

## Coding agents

Codex and Claude built most of the runtime, design, source import and guest screens, with first drafts from a harness calling Nexus Auto. The final stretch was built by Claude Code agents routed through Nexus Auto, reviewed and merged by Claude.

## Model option

Nexus Auto (open + closed) picks the model by default and records it on the receipt. Model keys lets a user bring their own key and model, labelled as their own key. Optional private planning calls Claude and OpenAI with operator keys and Nexus Auto combines the result into an editable brief.

## AI-assistance disclosure

Most code was written by AI agents (Codex, Claude and Nexus Auto agents), directed by Koushik. Tests and a live check ran per change. Generated apps are measured in a real browser: 56 of 72 runs passed every check with the current instructions, against 44 before (docs/eval/README.md). Median generation was 3.8 to 4.9 s and one app cost about $0.007. In the final stretch Nexus Auto build agents made 4,619 calls using 1,163 million tokens (1,150 million cached), all but 9 on `deepseek-v4p1-flash-1214-ultrafast`. At the published standard price that is about $6.85. The app's own generation and evaluation calls are extra.
