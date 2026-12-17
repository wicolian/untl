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
