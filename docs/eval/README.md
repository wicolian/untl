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

## First-seconds check and automatic fix

After Generate, Studio checks the preview frame for a script error, an unhandled rejection, a blank page or sideways overflow at 390 px, and sends one failed check through the repair path once when the build used Nexus Auto. Method: 30 non-dataset prompts (22 from `scripts/eval-generator.mjs`: p01 to p16 and p19 to p22; 8 from `scripts/eval-prompts-heldout.json`: h01 to h08) on a normal local server, and the first 20 of those on a local server with `UNTL_GUEST_ORIGIN=https://run.untl.fyi`, driven through the real Studio page at 1440; all 50 passed the check and 0 needed the fix. Good apps took about 0.4 s more (normal median 0.364 s, hosted median 0.372 s). To test the repair, 10 good generations (p01 to p10) were each broken on purpose in the reply before Studio saw it, two per kind: missing function, bad selector on load, rejection on load, empty first render and a 600 px wide table. The check found 10 of 10, the automatic fix repaired 9 of 10, and the repaired apps added a median 2.0 s (range 1.9 to 2.8 s). The one failed repair was an empty page with all scripts and body content removed; the page showed Fix with Nexus. On the hosted server, 3 prompts asking for server-enforced limits produced server actions and all 3 passed the check.
