# Repair evaluation

Fix with Nexus sends the broken app HTML and the fault text to `POST /api/generate` with `repair: true`, the same request the Fix with Nexus button sends. This evaluation measures how often the repaired app works and keeps its other features.

## Method

- 12 stored generated apps from `docs/eval/generator-after.json` were each broken in a different realistic way (script error, dead choice handler, save loses a field, wrong total, sideways overflow at 390, missing state after reload, save never called, runtime error on action, hidden main content, checkbox not saved, wrong difference sign, attached data rows not shown). Six more breaks on six different apps were unseen only for the first trial run (16 of 18); they were run again in the later trial runs after two case inputs were corrected.
- Each case in `scripts/eval-repair-cases.json` holds the exact find and replace break, the plain fault text, the target check and feature markers: visible headings, controls and labels from the original app, plus attached data row values where the app uses a dataset.
- Before repairing, the original app must pass all five generator checks (no JS error, main action works, state saved, state restored after reload, no sideways overflow at 390) and show every feature marker. The broken app must fail its target check.
- The repaired draft is launched and opened at 390 px wide with agent-browser and checked the same way. A case passes only when all three checks pass: `working` (all five generator checks), `keptFeatures` (every feature marker still shown after reload) and `targetFixed` (the target check passes, or the saved state matches the original app's saved state for the same input ignoring ids and timestamps, or the expected text is shown).
- Checks version 2. Script: `scripts/eval-repair.mjs`. All runs used local servers with the host Nexus key never printed or stored.

## Results

The shipped Fix with Nexus repaired 17 of 18 broken apps (11 of 12 and 6 of 6).

| Run | Cases | Passed | Working | Features kept | Target fixed | Median repair (s) | Worst repair (s) | Tokens | Cost (USD) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Old instructions, first 12 | 12 | 11 | 11 | 12 | 12 | 1.18 | 1.67 | 51,125 | $0.010063 |
| Old instructions, new 6 | 6 | 6 | 6 | 6 | 6 | 1.39 | 2.26 | 27,408 | $0.014602 |
| Trial instructions, first 12 plus new 6 | 18 | 18 | 18 | 18 | 18 | 1.30 | 2.27 | 82,982 | $0.024311 |

The one old-instruction failure was c10 (cafe checklist checkbox change not saved): the repaired app changed `loadState` to read `window.untl.data[stateKey]` instead of `window.untl.state[stateKey]`, so the tick saved but the checked fields changed after reload and the `working` check failed.

The trial instructions strengthened the repair prompt to name the fault root cause, keep every working feature and control, keep existing dataset names, fix formulas and saved fields together, and return one JSON object with escaped strings and no markdown fences. The exact trial prompt text is in `docs/eval/repair-trial-instructions.txt`; it was applied to the repair branch of `src/generator.rs` in a local build for the trial run and reverted afterwards. The rule was to ship the repair instruction change only if it is clearly better on both sets. The trial passed 12 of 12 on the first set against 11 of 12 old, but tied 6 of 6 on the new set, so the instruction change was not kept and `src/generator.rs` is unchanged.

### Run history

All runs in time order, including the bad ones. The last three are the published runs; times are when each run ended.

| Time (IST) | Instructions | Checks version | Passed | What changed from the run before |
| --- | --- | --- | --- | --- |
| 15:29 | Old (shipped) | 1 | 11 of 12 | First run. c12 failed: the break removed the only mention of the dataset name, which the repair request does not include. |
| 15:36 | Trial | 1 | 16 of 18 | Trial instructions; 6 new breaks added, unseen for this first trial run. c12 and n02 failed features kept: c12 still had the old break and n02 had a hidden heading as a feature marker. |
| 15:38 | Trial | 1 | 2 of 18 | c12 break corrected to a loop bound and n02 feature marker corrected to a visible heading; the server on port 4422 became unreachable after 2 cases and the rest failed with fetch failed. |
| 15:45 | Trial | 1 | 18 of 18 | Server restarted on port 4425. |
| 16:11 | Old (shipped) | 2 | 11 of 12 | Old instructions on checks version 2: feature markers must be shown in page text after reload, a case passes only when baseline and broken validation pass, `--validate-only` writes to a separate file, Markdown names the cases file, repaired HTML is stored. Published run; c10 failed. |
| 16:16 | Trial | 2 | 18 of 18 | Trial instructions again on checks version 2. Published run. |
| 16:17 | Old (shipped) | 2 | 6 of 6 | The 6 new breaks on the shipped instructions, for a fair comparison. Published run. |

## Files

- `docs/eval/repair-before.json` and `.md`: old instructions on the first 12 breaks.
- `docs/eval/repair-before-new6.json` and `.md`: old instructions on the 6 new breaks.
- `docs/eval/repair-after.json` and `.md`: trial instructions on all 18 breaks, with the repaired HTML for each case.

## What this does not show

- One model, one day, local servers. Results move between runs because the model answers differently each time: the old 12-case runs failed c12 at 15:29 and c10 at 16:11.
- The breaks are hand-written realistic faults, not all faults a person can cause.
- Repair time is the `POST /api/generate` wall time only, not the person's time or the browser check time.
- The check for kept features looks for visible text after reload; it does not prove every interaction still works.
