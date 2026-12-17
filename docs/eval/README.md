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

## Second round: old and new instructions (17 Dec 2026)

We read the 16 failed runs above, wrote 12 new held-out prompts in [scripts/eval-prompts-round2.json](../../scripts/eval-prompts-round2.json) before changing anything, then tried shared generation instructions in a local build to strengthen saved-state display after reload, saving on every action and reset, inline confirmation, null guards and compact output for long or vague requests. We ran the 24 prompts plus the new 12 in normal and hosted mode, twice each for the old instructions and twice each for the new ones, 36 prompts per run. The rule was to keep the new instructions only if both new totals beat both old totals of 72. The decision was not to keep the change: 53 does not beat 53, so `src/generator.rs` is unchanged.

| Instructions | Repeat 1 total, normal plus hosted (of 72) | Repeat 2 total, normal plus hosted (of 72) |
| --- | --- | --- |
| Old (shipped) | 52 | 53 |
| New (trial) | 60 | 53 |

The shipped instructions scored 56 of 72 in the first evaluation above and 52 and 53 of 72 here with 12 different held-out prompts, so a fair range is 52 to 56 of 72 (72% to 78%).

| Run | Passed of 36 | Of 24 | Of new 12 | Median time (s) | Tokens | Cost (USD) | Retried | Server actions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Old normal, run 1 | 27 | 20 | 7 | 3.7 | 250,613 | $0.246660 | 0 | 0 |
| Old normal, run 2 | 30 | 22 | 8 | 3.7 | 249,110 | $0.240659 | 1 | 0 |
| Old hosted, run 1 | 25 | 18 | 7 | 4.1 | 313,798 | $0.283983 | 4 | 2 |
| Old hosted, run 2 | 23 | 19 | 4 | 3.8 | 275,417 | $0.246782 | 2 | 2 |
| New normal, run 1 | 27 | 20 | 7 | 3.7 | 246,522 | $0.227152 | 0 | 0 |
| New normal, run 2 | 27 | 20 | 7 | 4.2 | 256,748 | $0.239515 | 0 | 0 |
| New hosted, run 1 | 33 | 23 | 10 | 4.1 | 260,638 | $0.221262 | 1 | 1 |
| New hosted, run 2 | 26 | 18 | 8 | 3.6 | 254,297 | $0.217197 | 0 | 0 |

Combined normal plus hosted totals per repeat: old 52 and 53, new 60 and 53. Hosted improved in both new runs, normal did not, and run-to-run change was up to 7 apps in hosted mode. All eight per-prompt files are named `generator-round2-*.json` and `.md` in this folder. Run-to-run variation is large, so one pair of runs is not enough to prove a small change.

## Third round: apps must not save on opening (17 Dec 2026)

One failure in round two was an app that saved a viewer ID when it opened, so the next person took over the previous vote. We added one paragraph to the generation instructions: never save before someone acts, and never use shared state to say who is looking. We ran the same 36 prompts as round two in normal and hosted mode, twice for the version before this change and twice for the version after it. Both versions ran at the same time on one machine, two generations at a time each. The rule was written before the runs: keep the change only if its total of 144 is no more than 4 below the old total.

| Instructions | Repeat 1 (of 72) | Repeat 2 (of 72) | Total (of 144) |
| --- | --- | --- | --- |
| Before | 52 | 51 | 103 (72%) |
| After (shipped) | 58 | 57 | 115 (80%) |

| Run | Passed of 36 | Of first 24 | Of other 12 | Median time (s) | Slowest (s) | Tokens | Cost (USD) | More than one model call |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Before, normal, run 1 | 26 | 19 | 7 | 4.6 | 8.6 | 246,089 | $0.241501 | 0 |
| Before, normal, run 2 | 26 | 18 | 8 | 5.0 | 20.2 | 251,449 | $0.258997 | 0 |
| Before, hosted, run 1 | 26 | 19 | 7 | 4.6 | 25.6 | 291,223 | $0.276462 | 3 |
| Before, hosted, run 2 | 25 | 17 | 8 | 4.6 | 10.0 | 266,333 | $0.243778 | 1 |
| After, normal, run 1 | 28 | 21 | 7 | 4.6 | 11.8 | 243,672 | $0.234726 | 0 |
| After, normal, run 2 | 29 | 20 | 9 | 4.6 | 11.4 | 252,601 | $0.243310 | 1 |
| After, hosted, run 1 | 30 | 21 | 9 | 4.5 | 34.3 | 296,101 | $0.287471 | 2 |
| After, hosted, run 2 | 28 | 21 | 7 | 5.1 | 33.3 | 301,518 | $0.284619 | 3 |

We kept the change. Each of the four runs after it beat its matching run before it, by 2 to 4 apps. That points to an improvement, but with 144 runs each a gap of this size can still be partly chance. These prompts are no longer unseen: the change came from reading a round two failure. Three prompts failed in all or nearly all runs of both versions: the reading log (r07), the Tamil sign-up form (r10) and the garden plot planner (r12). The slowest builds, up to 34 s, needed up to three model calls.

A first start was stopped after a few apps because the local test servers ran from the wrong folder and served no pages. Every app in both versions failed there, so those runs are not counted. Per-prompt results are in `generator-round3-*.json` and `.md`.

### Re-scoring with checker version 5 (17 Dec 2026)

The checker was corrected after we saw the round three results, so the version 5 numbers below are shown next to the published version 4 numbers, never in place of them. Three causes were confirmed on the saved HTML: the checker overwrote date segments with `5` (and skipped a real field named Minutes), it filled a Tamil email field with plain text because it trusted the label over the input type, and it stopped when the first primary click only opened a form with required fields. Version 5 uses the input type first (email, tel, url, number with min and max, date), leaves prefilled date and time inputs alone (including unlabeled segments), and fills and submits once when the first click opens a form with empty required fields. The check definitions did not change.

We added `--rescore FILE` to `scripts/eval-generator.mjs`: it launches the saved HTML from a finished run on a local server and checks it without generating again. `--legacy-v4` keeps the old version 4 behaviour for comparison. All eight round three files were re-scored both ways; the version 4 control matched the published version 4 results on all eight files.

| Run | Published version 4 | Re-scored version 5 |
| --- | --- | --- |
| Old normal, run 1 | 26 | 29 |
| Old normal, run 2 | 26 | 29 |
| New normal, run 1 | 28 | 31 |
| New normal, run 2 | 29 | 32 |
| Old hosted, run 1 | 26 | 28 |
| Old hosted, run 2 | 25 | 28 |
| New hosted, run 1 | 30 | 33 |
| New hosted, run 2 | 28 | 31 |
| All 288 | 218 (76%) | 241 (84%) |

Version 5 changed 23 apps from fail to pass and no app from pass to fail. The three hand checks from fail to pass (new normal run 1 r07 reading log, old hosted run 1 r10 Tamil sign-up, new normal run 1 r12 garden planner) and three that pass in both (old normal run 1 p01, p03, p07) saved and restored correctly when filled by hand in a browser. Per-prompt version 5 files are named `generator-round3-v5-*.json` and `.md` next to the version 4 files. The version 4 files are unchanged.

## First-seconds check and automatic fix

After Generate, Studio checks the preview frame for a script error, an unhandled rejection, a blank page or sideways overflow at 390 px, and sends one failed check through the repair path once when the build used Nexus Auto. Method: 30 non-dataset prompts (22 from `scripts/eval-generator.mjs`: p01 to p16 and p19 to p24; 8 from `scripts/eval-prompts-heldout.json`: h01 to h08) on a normal local server, and the first 20 of those on a local server with `UNTL_GUEST_ORIGIN=https://run.untl.fyi`, driven through the real Studio page at 1440; all 50 passed the check and 0 needed the fix. Good apps took about 0.4 s more (normal median 0.364 s, hosted median 0.372 s). To test the repair, 10 good generations (p01 to p10) were each broken on purpose in the reply before Studio saw it, two per kind: missing function, bad selector on load, rejection on load, empty first render and a 600 px wide table. The check found 10 of 10, the automatic fix repaired 9 of 10, and the repaired apps added a median 2.0 s (range 1.9 to 2.8 s). The one failed repair was an empty page with all scripts and body content removed; the page showed Fix with Nexus. On the hosted server, 3 prompts asking for server-enforced limits produced server actions and all 3 passed the check.
