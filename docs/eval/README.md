# Generator evaluation

Each prompt goes through a local Untl server with Nexus Auto. The app is launched, opened at 390 px wide in a real browser, used once and reloaded. An app passes only when all five checks pass: no script error, the main action works, the state is saved, the saved state is shown after a reload, and nothing overflows sideways. "Hosted" uses the same instructions as the hosted site, where an app may include a server action. The 12 held-out prompts were not used while the instructions were being improved.

| Prompts | Old instructions | New, first run | New, exact shipped version |
| --- | --- | --- | --- |
| Hosted, 24 prompts | 12 | 21 | 19 |
| Normal, 24 prompts | 17 | 21 | 20 |
| Hosted, 12 held-out prompts | 8 | 11 | 8 |
| Normal, 12 held-out prompts | 7 | 11 | 9 |
| All 72 | 44 (61%) | 64 (89%) | 56 (78%) |

The first run was made before two small edits to the instructions: the shared results paragraph and a correction to the save example. Results move by a few apps between runs because the model answers differently each time, so both runs are shown. The median generation took 3.8 to 4.9 seconds in the shipped version and one app cost about $0.007.

The reload check is strict. A timer that shows a finished session as "2s" counts as failed, because the checker looks for the exact saved value on the page.

What still fails most often: quizzes and the memory game that save but do not clearly show the saved progress after a reload, and very long or vague requests that reach the model's output limit (2 of 72).

The files named `before` and `after` in this folder hold the per-prompt results for the old instructions and the shipped version. To run it yourself, see the notes at the top of [scripts/eval-generator.mjs](../../scripts/eval-generator.mjs).
