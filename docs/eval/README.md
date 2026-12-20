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

## Builder evaluation on the connected map (20 Dec 2026)

The founder's 17 Dec test was that Lovable built an app in seconds while Untl returned HTML with no context. This evaluation measures the project builder (`/api/builds`) on 12 real prompts for the sales-engineering POC wedge and its neighbours. Each prompt runs against a sample SaaS map of four connected objects (Accounts, Deals, Tickets, Usage) with links. The prompts and the sample rows are in [builder-prompts.json](builder-prompts.json).

Method: `scripts/eval-builder.mjs` against a local server with Nexus Auto and `UNTL_PLAN_LIMIT=1000`, a fresh workspace account per run. The four datasets and three links are created through the API. Each prompt sends `POST /api/builds` with the prompt and its bound objects (all their fields), polls until done, reads the saved version source, then launches the app and opens it at 390x844 with agent-browser. Six checks, fixed before the first run:

- `mapBound`: the source calls `dataset("Name")` for every bound object, uses at least one field of each, and does not hard-code sample row values.
- `noDeadButtons`: the existing `honest.rs` dead-button check (ported to the scorer) finds no button without a working handler.
- `actionsAndTables`: `src/untl.json` declares at least one app table with columns and at least one action with a non-empty label.
- `emptyAndError`: the source renders an empty state (`Empty` from `@/components/ui/empty`) and an error state (`ErrorState` or `role="alert"`).
- `phoneRenders`: at 390x844 the app frame renders text, has no uncaught error and no horizontal overflow.
- `fastBuild`: the build finished in under 60 s without falling back to the one-page builder.

Before is commit `2d49de5` (baseline results in `builder-before.json` and `.md`). After is commit `347e82f` (results in `builder-after.json` and `.md`), with the one-page prompt change in `2ca1084`.

| ID | Prompt | Before | Before time (s) | After | After template | After time (s) |
| --- | --- | --- | --- | --- | --- | --- |
| b01 | Usage dashboard for Acme's admins, ending whe... | FAIL (actionsAndTables, emptyAndError) | 23.6 | PASS | Usage dashboard | 13.9 |
| b02 | Approval flow for discount requests over 20% | FAIL (actionsAndTables) | 21.8 | PASS | Discount approvals | 27.3 |
| b03 | Integration preview showing Acme's tickets fl... | FAIL (actionsAndTables, fastBuild) | 64.1 | PASS | Jira integration preview | 10.9 |
| b04 | Partner portal for our Q1 summit | FAIL (actionsAndTables) | 36.3 | PASS | Partner portal | 9.7 |
| b05 | Renewal tracker for my book of accounts | FAIL (actionsAndTables) | 26.7 | PASS | Renewal tracker | 9.2 |
| b06 | Support ticket triage board for our customer ... | FAIL (actionsAndTables) | 46.0 | PASS | Renewal tracker | 32.7 |
| b07 | Deal inspection workspace for a prospect call... | FAIL (actionsAndTables, emptyAndError) | 22.4 | PASS | Usage dashboard | 20.7 |
| b08 | Expansion planner showing which accounts have... | FAIL (actionsAndTables) | 37.9 | PASS | Usage dashboard | 44.9 |
| b09 | Customer onboarding tracker for new accounts ... | FAIL (actionsAndTables) | 44.2 | PASS | Renewal tracker | 17.6 |
| b10 | QBR brief page for one account with usage, de... | FAIL (actionsAndTables, phoneRenders) | 19.3 | PASS | Usage dashboard | 26.2 |
| b11 | At-risk account alerts for the renewal team | FAIL (actionsAndTables) | 41.8 | PASS | Usage dashboard | 20.2 |
| b12 | Deal registration portal for channel partners | FAIL (actionsAndTables) | 46.0 | PASS | Partner portal | 17.5 |

| Run | Passed | Map | Buttons | Actions+tables | Empty/error | Phone | Under 60 s | Median build (s) | Model calls | Tokens | Cost (USD) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Before | 0 of 12 | 12 | 12 | 0 | 10 | 11 | 11 | 36.3 | 153 | 3,723,513 | $0.6609 |
| After | 12 of 12 | 12 | 12 | 12 | 12 | 12 | 12 | 17.6 | 93 | 2,358,403 | $0.2822 |

The median is the lower middle of 12. Baseline b03 was 64.1 s and b10 overflowed at 642 px wide on a phone; the after run has no failure.

An intermediate try is not in the table: feeding sample rows and the new prompt and repair checks without starter templates. On its first three prompts, b01 and b02 hit the 24-call cap (63 s and 61 s) and b03 fell back to the one-page builder, so the run was stopped after 3 of 12. That is why the builder now routes template-shaped prompts to a working starter (dashboard, approval, integration preview, partner portal, tracker) and edits it.

What this does not cover: one run per prompt, one model (Nexus Auto), synthetic sample rows, a phone check at page load (not full interaction), and connector actions are checked as declarations in the source, not executed against a live Jira or database.

## Builder intelligence layer: on and off (20 Dec 2026)

The layer is the skills block in the builder prompt, a design lint on every passing build, a once-only design review at finish, and the intent step (one fast call that reads who, job, audience, data and end condition before a new build). `UNTL_BUILDER_SKILLS=off` turns all four off, so one binary runs both arms. Reasoning summaries are not switched.

Method: two local servers from the same commit (`perf/skills-trim`) with Nexus Auto and `UNTL_PLAN_LIMIT=1000`. `scripts/eval-builder.mjs --intent` calls `POST /api/builder/intent` first and passes the intent to `POST /api/builds`, as Studio does (a question is skipped). Nine prompts in [builder-prompts-skills.json](builder-prompts-skills.json): five template-shaped prompts from the connected-map set and four open ones (event check-in, lunch poll, room booking, standup notes). Three rounds per arm, 27 builds each. Raw results are in [builder-skills/](builder-skills/). "AI-UI tells" counts the review's own tell list in the final source (with its overlay and kit exceptions) plus raw `<table>` and `<button>`, so it shows whether the rule held, not general design quality.

What changed in `perf/skills-trim`: the skills block now rides in the system message after the fixed system prompt (a byte-stable prefix per build, so Nexus prompt caching reuses it instead of charging for it on each call); template-shaped prompts (a starter is already in the project) get only the anti-slop and data-apps digests plus a KEEP THE STARTER instruction to edit rather than rewrite working starter files; and the data skill joins prompts that save entries (polls, votes, surveys, quizzes, feedback, comments, notes, posts). Before this trim the layer measured 16/27 pass at 30.4 s median and 319k tokens per build against 14/27 at 18.3 s and 266k without it.

| | layer on | layer off |
|---|---|---|
| Builds run | 27 | 27 |
| Passed all 6 checks | 18 | 18 |
| One-page fallbacks | 0 | 0 |
| Median wall time, s (incl. intent) | 22.6 | 21.5 |
| Median intent step, s | 1.3 | 0.0 |
| Tokens per build (avg) | 269693.6 | 224463.9 |
| Cost per build (avg, USD) | 0.0346 | 0.0352 |
| Model-loop builds per app (avg) | 1.7 | 1.3 |
| Failed builds per app (avg) | 0.3 | 0.04 |
| Finish holds per app (avg, repair rounds) | 0.0 | 0.0 |
| AI-UI tells in final source (total) | 0 | 4 |
| Apps with any tell | 0 | 4 |
| Apps that finished with review issues left | 0 | 0 |
| Reasoning summary steps shown (total) | 187 | 173 |
| check mapBound | 27/27 | 27/27 |
| check noDeadButtons | 27/27 | 27/27 |
| check actionsAndTables | 18/27 | 18/27 |
| check emptyAndError | 26/27 | 27/27 |
| check fastBuild | 27/27 | 27/27 |
| check phoneRenders | 27/27 | 27/27 |

What it shows, honestly:

- Pass rate 18 of 27 with the layer and 18 of 27 without. All 9 failures in each arm are the three open prompts (lunch poll, room booking, standup notes) failing `actionsAndTables`; n02 with the layer also missed the error state once. No prompt failed for any other check.
- No app with the layer shipped an AI-UI tell; 4 apps without it used a raw HTML table or button instead of the kit components (b06 twice, n01, n03).
- The speed gap closed to 1.1 s: median 22.6 s with the layer against 21.5 s without (was 30.4 s against 18.3 s before the trim). Tokens per build are still 20 % higher (269.7k against 224.5k), but average cost per build is about the same ($0.0346 against $0.0352) because the skills block and the fixed prompt hit the Nexus prompt cache. A probe of one template build showed call 0 at 19,610 prompt tokens with 19,462 cached (the template skills prefix is shared across builds), later calls 23,594 to 25,218 of 23,723 to 25,525 cached, and call cost falling from $0.0172 to $0.00074.
- Template-shaped prompts now send only the anti-slop and data-apps digests (about a tenth of the full five-skill block: 206 tokens against 2,058) and tell the model to keep the starter's structure and edit only what the request needs. Open prompts still get the full block (design, ux, anti-slop, data-apps, security, with security ranked first for outside audiences).
- The lunch poll now gets the data-apps skill, and its build declared a table more often, but n02, n03 and n04 still fail `actionsAndTables` in both arms: they save entries with `useRecords`, which the data skill recommends for simple lists, while the check asks for declared tables and labelled actions. The check and the skill still need to agree.
- The finish review held the agent 0 times in 54 builds: the tells were fixed or never written before finish. It stays as a safety net.
- Median wall time without the layer moved from 18.3 s to 21.5 s between the two runs; the box was busy during this run (b01 with the layer ranged from 10 s to 47 s), so compare the two arms within a run rather than across runs.

What this does not cover: three rounds per arm (b01 with the layer ranged from 10 s to 47 s), one model router, synthetic rows, a phone check at page load only, a tell count that uses the layer's own rule, and cached-token evidence from one probe build rather than per-build accounting (the eval's aggregate receipt does not break out cached tokens).

## Builder evaluation: 33 prompts, 3 repeats (20 Dec 2026)

Follow-up to the 12-prompt run above. 18 more B2B prompts were added (b13 to b30: sales POCs on other objects, partner and event portals, ops consoles, approval flows, customer pages, internal tools, awkward user wording, single-object and all-four-object binds) and 3 non-template prompts (b31 to b33: check-in desk, field visit log, warehouse return form, which match no starter template). All 33 prompts and the sample rows are in [builder-prompts.json](builder-prompts.json). The six checks are unchanged from the 12-prompt run.

Method: `scripts/eval-builder.mjs` against a local server built from the branch, with Nexus Auto and `UNTL_PLAN_LIMIT=1000`. A fresh workspace account per prompt: the four sample datasets and three links are created through the API for each prompt, because the 3 MB per-workspace project file cap failed every build after the 13th prompt when one account was reused for all 30. Three repeats of 30 prompts ran at the same time (one build per repeat process, at most 3 builds in parallel), then three repeats of the 3 non-template prompts. Each build is `POST /api/builds`, polled until done, source read from the saved version, app launched and opened at 390x844 with agent-browser. p90 is the nearest-rank 90th percentile of build wall time. The pass pattern is the three-run outcome per prompt (111 = passed all three, 000 = failed all three).

Before is commit `bb84666` (`origin/main` at the start). After is commits `b3ab878` (prompt rules, starter routing, eval script) and `6426d2d` (generated-file edits refused, action names escaped). Per-repeat files are `builder-30x3-before-r1..3` and `builder-30x3-after-r1..3` in this folder.

| Run | Passed of 30 | mapBound | noDeadButtons | actionsAndTables | emptyAndError | phoneRenders | fastBuild | Median (s) | P90 (s) | Mean (s) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Before, repeat 1 | 21 | 23 | 30 | 29 | 30 | 27 | 29 | 23.3 | 48.5 | 27.7 |
| Before, repeat 2 | 22 | 24 | 30 | 29 | 30 | 29 | 28 | 22.9 | 47.7 | 28.8 |
| Before, repeat 3 | 23 | 24 | 30 | 30 | 30 | 30 | 29 | 18.9 | 42.7 | 24.9 |
| After, repeat 1 | 30 | 30 | 30 | 30 | 30 | 30 | 30 | 19.6 | 30.8 | 22.0 |
| After, repeat 2 | 25 | 29 | 29 | 29 | 29 | 27 | 27 | 22.0 | 48.4 | 29.3 |
| After, repeat 3 | 29 | 30 | 30 | 30 | 30 | 30 | 29 | 26.5 | 45.2 | 29.3 |

Per check over 3 repeats (90 builds each):

| Check | Before | After |
| --- | --- | --- |
| mapBound | 71 of 90 (78.9%) | 89 of 90 (98.9%) |
| noDeadButtons | 90 of 90 (100%) | 89 of 90 (98.9%) |
| actionsAndTables | 88 of 90 (97.8%) | 89 of 90 (98.9%) |
| emptyAndError | 90 of 90 (100%) | 89 of 90 (98.9%) |
| phoneRenders | 86 of 90 (95.6%) | 87 of 90 (96.7%) |
| fastBuild | 86 of 90 (95.6%) | 86 of 90 (95.6%) |

Overall: before 66 of 90 (73.3%), after 84 of 90 (93.3%). Median build 22.9 s in both; p90 47.4 s before and 45.2 s after; mean 27.1 s before and 26.9 s after. Tokens 25,091,338 before and 22,333,742 after; cost $3.1671 before and $3.0330 after; model loop builds 156 before and 124 after.

Variance between runs: before run totals were 21, 22 and 23; 18 of 30 prompts passed all three runs, 5 failed all three (b03, b14, b18, b26, b29) and 7 were mixed. After run totals were 30, 25 and 29; 24 of 30 prompts passed all three runs, none failed all three, and 6 were mixed: b10, b18, b23, b24 and b28 passed two of three (all failed repeat 2) and b12 passed two of three (failed repeat 3).

What failed after the fixes:

- b10 repeat 2: phone overflow 601 > 364 at 390 px.
- b12 repeat 3: 61.0 s, over the 60 s limit.
- b18 repeat 2: 92.8 s.
- b23 repeat 2: 61.4 s.
- b24 repeat 2: the app frame did not appear (the browser session dropped during the check; repeats 1 and 3 passed).
- b28 repeat 2: one-page fallback after 72.8 s; the project builder did not finish and fell back.

The dominant before failure was sample values copied from the sample rows into source: 19 of the 19 mapBound failures named values such as Priya Nair, Acme Robotics, Acme Robotics expansion and deal stage names. Fixes in `src/builder/prompt.rs`: no sample value may appear as a string literal; build filter options, chips and sort orders from the real rows at runtime; match a named company at runtime instead of completing its name from a sample row; call `dataset("Name")` with the literal name; keep a starter's tables and labelled actions; wrap Tabs lists too and use no fixed width wider than the screen. Fixes in `src/builder/starters.rs`: routing words for ops and console prompts to the dashboard starter and for ticket, support, escalation, filter and status page prompts to the tracker starter, so 7 of the 18 new prompts start from a template instead of from scratch. Fixes in `scripts/eval-builder.mjs`: a fresh workspace per prompt and an optional `--dump DIR` to save each prompt's source files.

### Non-template prompts b31 to b33

The 3 non-template prompts were added after a live demo recording showed a check-in app taking 48 to 64 s, with failed build steps and one run looping on a TypeScript error in `src/actions.ts`. Before is `bb84666`, after is `6426d2d`. Per-repeat files are `builder-nontemplate-before-r1..3` and `builder-nontemplate-after-r1..3`.

| Prompt | Before time (s) | Before calls | Before builds | Before pass | After time (s) | After calls | After builds | After pass |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| b31 Check-in desk | 75.1, 55.2, 53.9 | 20, 16, 17 | 3, 3, 3 | 2 of 3 | 36.6, 45.7, 89.3 | 12, 14, 24 | 3, 2, 3 | 2 of 3 |
| b32 Field visit log | 42.2, 54.5, 35.5 | 11, 21, 11 | 3, 3, 2 | 3 of 3 | 64.5, 47.1, 29.1 | 20, 18, 7 | 2, 2, 2 | 2 of 3 |
| b33 Return request form | 32.4, 53.6, 41.9 | 10, 17, 16 | 2, 3, 2 | 3 of 3 | 40.7, 58.2, 46.8 | 16, 18, 16 | 3, 2, 3 | 3 of 3 |

Overall: before 8 of 9 passed, median 53.6 s, p90 75.1 s, mean 15.4 calls, max 21 calls, max 3 builds. After 7 of 9 passed, median 46.8 s, p90 89.3 s, mean 16.1 calls, max 24 calls, max 3 builds. The two failures are the 60 s fastBuild check (b31 repeat 1 at 75.1 s before, b31 repeat 3 at 89.3 s and b32 repeat 1 at 64.5 s after).

No `actions.ts` type-error loop happened in these 18 local runs: every run ended in at most 3 builds and 24 model calls, and no build diagnostic pointed at `actions.ts`. The loop cause found by reading the code: Untl regenerates `src/actions.ts` and `src/data/bindings.ts` from `src/untl.json` on every build, and an agent edit to either file was accepted by the write tool and then overwritten on the next build, so the same TypeScript error returned until the 24-call cap. A second cause made a generated `actions.ts` fail to compile on its own: an action name that camel-cases to a JavaScript keyword or an imported name (`call`, `act`, `switch`, `Row`) produced an invalid declaration. Fix in `src/builder/derived.rs` and `src/builder/agent.rs`: agent write, edit and delete calls to a generated `actions.ts` or `bindings.ts` are refused with a message that points to `src/untl.json`; a build diagnostic in either file adds the same note; action names that collide with keywords, imports or TypeScript globals get a trailing underscore. Tests: `derived::tests::action_names_never_clash_with_imports_or_keywords`, `derived::tests::generated_files_cannot_be_edited_by_the_agent`, `builder::tests::the_agent_cannot_edit_generated_actions_and_bad_action_names_are_escaped` and `builder::tests::the_router_picks_a_template_for_ops_and_ticket_prompts`. All four fail on `bb84666`.

These 3 prompts are still slow because they build from scratch with 7 to 24 model calls; the template gap for them remains open.

What this does not cover: one model (Nexus Auto), synthetic sample rows, 3 repeats per prompt (run totals moved by up to 5 of 30), a phone check at page load only, and connector actions are checked as declarations, not executed against a live Jira or database. The 30-prompt after run used commit `b3ab878`; the non-template after run used `6426d2d`.
