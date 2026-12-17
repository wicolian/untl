# Shared scorecards: privacy-preserving cross-company benchmarks

Status: design only. Nothing in this document is implemented or live. Legal review, consent wording and a real privacy review stay open and need a person, not an agent. This document answers UNTL-56 and UNTL-78 together.

## What a shared scorecard is

An opt-in aggregate view that compares how similar companies use an app (for example response time, completion rate and workload) without exposing any company's own rows. A scorecard is a product option for participating companies only. A company that does not opt in never contributes and never sees cohort results.

## Opt-in

- Opt-in is explicit, written, separate from the general terms, and names the exact measures, the cohort rules, the minimum group size, the retention period and how to withdraw.
- The company opts in once for all of its workspaces; the workspace owner acts for the company. Guests and app participants are never asked. A company counts once in a cohort even when it has several workspaces, so ten workspaces of one company cannot pass a ten-company threshold.
- The record stores only the company, its workspaces, the decision, the version of the consent text and the time. It does not copy member names, guest names, emails or app rows.
- Turning it on is reversible at any time (see Withdrawal). Default is off for every existing and new workspace.
- No scorecard is published from a cohort until every participating company in it has accepted the same consent version.

## Comparable cohorts

- A cohort groups companies only on comparable evidence: same app purpose or template family, similar workload band (for example number of runs per month), similar company size band and similar period.
- Quality is normalised before comparison, for example completion rate as a share of started runs and time as a median per run, not raw totals. Workload is reported as a band or per-run normalised figure, never as an absolute count that identifies one company.
- A cohort is formed only when there are enough comparable companies in every dimension it slices by. If a slice would leave fewer than the minimum group size, that slice is not published.
- Do not report win rates, rankings or "better than" claims before comparable evidence exists. The first release shows only descriptive cohort figures (a rounded median and interquartile range, never a min-max range whose ends are one company's exact value) and a plain note when evidence is still too thin.

## Minimum group size and suppression

- Minimum group size: **10 distinct companies** in a published cohort (proposed; legal and privacy review must confirm the number). The pure function in `web/src/scorecards.ts` with a test in `web/tests/scorecards.test.ts` covers group size and dominance only; complementary suppression is a separate cell-level step applied before every publication.
- Suppress any cohort with fewer than 10 companies, and any cohort where one company contributes more than 40% of the underlying records. A company count alone does not guarantee privacy: a large dominant company or a rare pattern can still be inferred from a small group.
- Complementary suppression: if publishing one cell would let someone subtract published totals to recover a suppressed cell, suppress the smallest matching cell too. Never publish a grand total that exposes a small cohort.
- Round published figures to reduce differencing (for example whole percentages or one decimal), and show ranges instead of exact counts where a count could identify a company.
- Suppression is applied on every publication, including after withdrawals and new joins.

## Withdrawal

- A company can withdraw at any time from the workspace settings; withdrawal applies to all of its workspaces together. It stops future contribution immediately.
- The next publication recomputes every affected cohort without that company's records and re-applies suppression; if a cohort falls below the minimum group size it is suppressed.
- Already published aggregate reports cannot be recalled from third parties; the design says so in the consent text. Where the published copy is under our control, it is regenerated or removed at the next publication.
- The withdrawal record keeps the company, time and consent version only. Raw contribution rows are not kept for re-use.

## What is never published

- Raw cross-company rows, individual submissions, free text, member or guest names, emails, keys, app HTML or state.
- Any company-identifiable data: company name, workspace id, domain, contact, or a figure unique to one company.
- Exact counts or totals for any cohort below the minimum group size, or any cell that would reveal one by subtraction.
- Win rates, rankings or comparisons before comparable evidence exists, and any slice where one company dominates.
- Cohort results to companies that have not opted in.

## Open questions (need people, not code)

- Legal review of consent wording, data-processing terms and withdrawal obligations in each market.
- Whether 10 companies and the 40% dominance cap are strong enough for small sectors; a privacy expert should set the final thresholds.
- Cross-company data location, retention period and who can approve a publication; all need an owner before any build.
