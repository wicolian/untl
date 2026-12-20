# Benchmarks

## Reuse a saved skill against generating again

One job, repeated 10 times each way, against a local Untl server with Nexus Auto on 17 Dec 2026:

> Make a volunteer sign-up sheet for a beach cleanup on Saturday. Collect name, email and a shift choice of morning or afternoon. Show the list of everyone who signed up and let people remove their own entry.

| Repeat | Generated each time: median | Generated each time: worst | Reused as a saved skill: median | Reused as a saved skill: worst |
| --- | --- | --- | --- | --- |
| Time | 5.6 s | 6.7 s | 0.02 s | 0.12 s |
| Tokens | 6,898 | 7,872 | 0 | 0 |
| Cost (USD) | $0.006759 | $0.008221 | $0.000000 | $0.000000 |

Totals over the 10 repeats: generated 69,406 tokens and $0.068241; reused 0 tokens and $0. Saving the skill once before the reuse repeats took 12 ms and no model call. All 10 generations succeeded (0 retried, model `deepseek-v4p1-flash-1214-ultrafast`) and all 10 reused apps launched.

An earlier run of the same job and script, before a few small script hardening edits, gave: generated median 3.6 s, worst 4.1 s, median 6,804 tokens, total $0.065892; reused median 0.03 s, worst 0.04 s, 0 tokens, $0. Time moved with Nexus latency that day, so the table shows the final run and both are reported rather than only the faster one.

### Method

- Script: `scripts/benchmark-reuse.mjs`. Command: `node scripts/benchmark-reuse.mjs --base http://127.0.0.1:4421 --out docs/eval/reuse-benchmark --repeats 10`.
- Fresh workspace account. One local loopback server with the host Nexus key and `UNTL_PLAN_LIMIT=1000`.
- Generated each time: `POST /api/generate` (Nexus Auto, same prompt every repeat) then `POST /api/apps` to launch it. Time is wall time measured in the script with `performance.now()` around those two HTTP calls to the local server, including local HTTP and JSON overhead, not server-side time. Tokens and cost are the receipt returned for that generation, which includes any retry attempts.
- Reused as a saved skill: one generated app was saved with `POST /api/skills` (title and HTML only), then each repeat fetched it with `GET /api/skills/{id}` and launched it with `POST /api/apps`. No model call is made, so tokens and cost are 0. Time is measured the same way around those two calls.
- Repeats ran one after the other. Closing each app afterwards is outside the timed window. No browser was opened, so the time is time to a launched app link, not time to a rendered first screen.
- Per-repeat rows are in `docs/eval/reuse-benchmark.json`.

### What these numbers do not show

- They are one job, one prompt, one local machine and one day. They do not show production network or CDN latency, browser render time, or traffic from several people at once.
- They do not measure quality or variation. A reused skill returns the same fixed HTML every time, so it does not adapt to new wording, new data or a different request, and it does not get better or worse between repeats. A generated app is a new model answer each time and can vary in structure and correctness.
- They do not include human time: deciding a job repeats often enough, saving the skill, finding it later, or editing the app when the job changes. A saved skill only helps when the same job repeats; for a changed job, generating again or revising the draft is needed.
- They do not include the first generation needed before a skill exists. The saved skill was made from a generated app; only the 12 ms save call is recorded separately.
- Retries are included in the generated time, tokens and cost if they happen (none did in this run), but they are not shown separately in the table. Model failures, rate limits and allowance limits are not part of the measurement. Cost is the `usage.cost` returned on the Nexus receipts at the time of the run, not an invoice, and token counts include prompt and completion tokens.
- Ten repeats give a rough median and worst case, not a confidence interval. Other prompts, models or providers were not measured.

## Reuse a saved skill with participant actions per run

A second run on 17 Dec 2026, 3 repeats each way, against a local Untl server with Nexus Auto, using the same prompt and the extended script. Every launched app in both arms got the same one guest submission through its share link (`POST /api/share/{token}`), timed separately as `participantMs` (the local HTTP round trip for that one submission, not human time in a browser) and included in the run time:

| Repeat | Generated each time: median | Generated each time: worst | Reused as a saved skill: median | Reused as a saved skill: worst |
| --- | --- | --- | --- | --- |
| Time | 4.8 s | 5.4 s | 0.03 s | 0.03 s |
| Prompt tokens | 2,489 | 2,489 | 0 | 0 |
| Completion tokens | 4,473 | 4,602 | 0 | 0 |
| Total tokens | 6,962 | 7,091 | 0 | 0 |
| Cost (USD) | $0.006969 | $0.007038 | $0.000000 | $0.000000 |
| Participant actions | 1 | 1 | 1 | 1 |
| Guest submission time | 13 ms | 14 ms | 12 ms | 13 ms |

Totals over the 3 repeats: generated 20,612 tokens (7,467 prompt and 13,145 completion) and $0.020798; reused 0 tokens and $0; 3 participant actions in each arm. Saving the skill once took 14 ms and no model call. All 3 generations succeeded (0 retried, model `deepseek-v4p1-flash-1214-ultrafast`), all 3 reused apps launched, and all 6 guest submissions succeeded. The run made 3 model calls in total.

Method: `node scripts/benchmark-reuse.mjs --base http://127.0.0.1:4422 --out docs/eval/reuse-benchmark-3 --repeats 3`. Time is wall time around the HTTP calls that produce a launched app link and one guest submission: generate, launch and submit for generated; fetch skill, launch and submit for reused. Closing each app is outside the timed window. Per-repeat rows are in `docs/eval/reuse-benchmark-3.json`. The limits in "What these numbers do not show" above apply here too.

## Builder: template-first starters against from-scratch (20 Dec 2026)

Twelve connected-map POC prompts (Accounts, Deals, Tickets, Usage) built through `/api/builds` on a local server with Nexus Auto, then launched and opened at 390x844 with agent-browser. Full method, checks and per-prompt rows are in [docs/eval/README.md](eval/README.md) and `docs/eval/builder-before.json` / `builder-after.json`.

| Version | Commit | Prompts passing all six checks | Median build (s) | Model calls | Tokens | Cost (USD) |
| --- | --- | --- | --- | --- | --- | --- |
| From scratch (baseline) | `2d49de5` | 0 of 12 | 36.3 | 153 | 3,723,513 | $0.6609 |
| Template-first + map samples + repair checks | `347e82f` | 12 of 12 | 17.6 | 93 | 2,358,403 | $0.2822 |

The six checks per prompt: bound map objects used and no invented rows; no dead buttons; app table and labelled action declared; empty and error states; renders at phone width with no overflow; builds in under 60 s. Before the change, every prompt failed the actions-and-tables check and b10 overflowed on a phone; after, all 12 passed.

What this does not show: one run per prompt and one model. It does not measure design quality or human review time, and it does not execute Jira or database actions against a live connection.

## Builder: 33 prompts, 3 repeats (20 Dec 2026)

33 connected-map prompts (the 12 above, 18 more B2B prompts and 3 non-template prompts) built through `/api/builds` on a local server with Nexus Auto, 3 repeats each (99 builds per version), then launched and opened at 390x844 with agent-browser. Full method, per-check rates, variance and per-prompt rows are in [docs/eval/README.md](eval/README.md); per-repeat files are `docs/eval/builder-30x3-before-r1..3.json` and `builder-30x3-after-r1..3.json`, and `builder-nontemplate-before-r1..3.json` / `builder-nontemplate-after-r1..3.json`.

| Version | Commit | Passed of 90 | Median build (s) | P90 build (s) | Model loop builds | Tokens | Cost (USD) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Before | `bb84666` | 66 (73.3%) | 22.9 | 47.4 | 156 | 25,091,338 | $3.1671 |
| After | `b3ab878` | 84 (93.3%) | 22.9 | 45.2 | 124 | 22,333,742 | $3.0330 |

Per check over 90 builds: mapBound 78.9% to 98.9%, noDeadButtons 100% to 98.9%, actionsAndTables 97.8% to 98.9%, emptyAndError 100% to 98.9%, phoneRenders 95.6% to 96.7%, fastBuild 95.6% to 95.6%. Repeat totals were 21, 22, 23 before and 30, 25, 29 after. The dominant before failure was sample values copied into source (19 of 19 mapBound failures).

The 3 non-template prompts (check-in desk, field visit log, return request form): 8 of 9 passed before at median 53.6 s and p90 75.1 s, 7 of 9 after at median 46.8 s and p90 89.3 s; max 21 calls and 3 builds before, 24 calls and 3 builds after. No `actions.ts` type-error loop happened in these runs; the loop cause fixed in `6426d2d` is that agent edits to the generated `src/actions.ts` and `src/data/bindings.ts` were overwritten on the next build, plus action names that camel-case to keywords or imports made the generated file invalid.

What this does not show: one model, synthetic rows, 3 repeats per prompt, a phone check at page load only, and no live connector actions. The 30-prompt after run used `b3ab878`; the non-template after run used `6426d2d`.
