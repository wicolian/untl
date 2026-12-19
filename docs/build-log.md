# Untl build log: build week, 14 to 19 December 2026

This log shows how Untl was built during the build week, from real repository data only. The tables come from merged pull requests in `wicolian/untl` and from `git log`. Run `node scripts/build-log.mjs` from the repo root to regenerate them. The script reads `gh pr list` and `git log`, so every number can be checked.

All times are shown in PST (UTC-8) and IST (UTC+5:30). Both zones have no daylight saving in December.

## How the log marks a pull request as Nexus-built

The authoritative evidence is the list in [docs/nexus.md](nexus.md). On 19 December 2026, the builder session logs were matched against each `git push` and each pull request branch. That match found 79 merged pull requests whose branch was pushed from a Claude Code builder session routed only through Fireworks Nexus Auto (#30 to #47, #49, #51 to #57, #59 to #80, #82, #90 to #107, #112, #114 to #116, #119, #123, #133 to #136, #140 and #145).

Pull request bodies and commit messages carry no machine-readable Nexus marker. This log uses the `docs/nexus.md` list as the evidence and marks only those 79 pull requests as Nexus-built. A pushed branch can also carry fixes from the reviewing Claude session, so "yes" means "built mainly through Nexus", not "every line".

Other marks in the tables:

- **no**: built with Codex or Claude directly, or merged after the 19 December session-log count with no Nexus attribution in its body or commits. Pull requests #147 to #153 are in this group: they merged after `docs/nexus.md` was written and their bodies and commits do not say they were built through Nexus.
- **draft**: #146 started from a Nexus-written draft and was finished by Claude through three review rounds. It is not counted as Nexus-built.

## What Nexus caught or changed

These five cases come from pull request bodies. Each one links to the pull request.

1. **A Nexus budget leak on failed calls ([#59](https://github.com/wicolian/untl/pull/59)).** Breaking the local server and the routes on purpose found that `engine::reserve` decremented `UNTL_PLAN_LIMIT` before the request was sent. With `UNTL_PLAN_LIMIT=2` and a proxy that answered 503, the budget was spent although no tokens were spent, and later calls failed with "The planning budget for this server is exhausted." until restart. The fix spends the allowance only on calls that get a reply.
2. **Bad Nexus replies now get one retry with the exact reason ([#61](https://github.com/wicolian/untl/pull/61)).** On the hosted demo, a common starter prompt could return "The model did not return a compatible server action." and the person saw that error on the first click, because the reply was never checked or retried. The builder now validates the reply before returning it (complete HTML, a valid server action, script syntax). If the check fails, it asks Nexus once more with the exact reason and the failed reply, then asks once more for a version with no server action. The extra calls fit in one allowance slot and one 114-second budget.
3. **Generated apps are checked in the first seconds and fixed once automatically ([#74](https://github.com/wicolian/untl/pull/74)).** Before this change, a script error, blank page or sideways overflow on a phone reached the person first, and they had to click Fix with Nexus themselves. Because Nexus builds an app in about 4 seconds, the preview now runs a first-seconds check at 390 px. One failed check sends the error and source through the repair path once. A second failure shows the Fix with Nexus button.
4. **Repair quality was measured, not assumed ([#80](https://github.com/wicolian/untl/pull/80)).** Before this change, nobody knew how often Fix with Nexus turns a broken app into a working one. The builder added a repair evaluation with 18 broken generated apps and fixed checks. The shipped Fix with Nexus repaired 17 of 18 broken apps (11 of 12 and 6 of 6) and kept their other features.
5. **A repeated draft request no longer spends a second Nexus call ([#51](https://github.com/wicolian/untl/pull/51)).** Review of this pull request found that draft retries could spend a second Nexus call or make a second draft on the hosted site. The fix sends a `requestId` with every draft call. The server returns the existing draft for a repeated `requestId` before any model call, and a repeated request does not reserve another allowance slot.

## Phases

<!-- build-log:phases:start -->
| Phase | PRs | First opened (PST / IST) | Last merged (PST / IST) | PR count | Nexus-built | Nexus share | Delivered |
| --- | --- | --- | --- | ---: | ---: | ---: | --- |
| Foundation | #1 to #29 | Dec 15 02:31 / Dec 15 16:01 | Dec 16 17:30 / Dec 17 07:00 | 27 | 0 | 0% | Built the Untl workspace, the manifest runtime, temporary review rooms, custom apps from selected fields, AWS launches with Slack approvals, sign-up, agent task claiming, and archive export. Built with Codex and Claude directly. |
| Run-time Nexus features | #30 to #49 | Dec 16 20:23 / Dec 17 09:53 | Dec 16 23:53 / Dec 17 13:23 | 19 | 19 | 100% | Added Nexus receipts with cost, the hosted demo allowance, Summarize and Ask, Fix with Nexus, Translate, retries, the results report, agent drafts and Run again. |
| Agents, search and hardening | #51 to #82 | Dec 16 23:29 / Dec 17 12:59 | Dec 17 04:52 / Dec 17 18:22 | 31 | 30 | 97% | Added the agent quick start and packaged skill with attack tests, generator evaluation rounds, live build progress, draft versions, search across closed apps, budget and limit fixes, starter apps, and benchmarks. |
| Security review | #83 to #89 | Dec 17 05:20 / Dec 17 18:50 | Dec 17 07:05 / Dec 17 20:35 | 7 | 0 | 0% | Codex built safer answers and downloads, versioned answers, delegated tasks, signed owner decisions and scoped agent tools. |
| Limits, stand-ins and billing | #90 to #110 | Dec 17 07:05 / Dec 17 20:35 | Dec 17 09:37 / Dec 17 23:07 | 21 | 18 | 86% | Added run-again settings, decision history with evidence, stand-in webhooks and recovery, shared scorecards, fair per-workspace build slots, checker version 5, time-limited access links, template import checks, reviewed live product queries, plan tiers with spend limits, and post-build checks. |
| App platform, builder and connectors | #112 to #143 | Dec 17 10:15 / Dec 17 23:45 | Dec 18 09:11 / Dec 18 22:41 | 32 | 11 | 34% | Added AI steps and live records, the app assistant, the .untl.html app file with versions, voice input, the new start screen and templates, the full-window editor, app tools, the microVM React project builder, app tables and server functions, self-host, the Postgres, HTTP API and Jira connectors, and the design kit. |
| Business map, sharing and domains | #144 to #146 | Dec 18 12:54 / Dec 19 02:24 | Dec 18 15:08 / Dec 19 04:38 | 3 | 1 | 33% | Added the Business map of sources, objects, apps and access, rewrote the landing page around it, and served link apps on the owner's own subdomain with email sign-in. |
| GTM and judge copy | #147 to #153 | Dec 18 23:22 / Dec 19 12:52 | Dec 19 09:22 / Dec 19 22:52 | 7 | 0 | 0% | Told one true story for judges in README, docs and site, seeded demo workspaces with a sample company, added map link editing, started the shared object store for self-host, moved Studio to a shadcn foundation, fixed folder pages and 404 on untl.fyi, and corrected final judge copy. |
<!-- build-log:phases:end -->

## Every merged pull request

"Minutes open" is the time from pull request creation to merge, rounded to 0.1 minutes. "Lines changed" is additions plus deletions as GitHub reports them.

<!-- build-log:prs:start -->
| PR | Title | Opened (PST) | Opened (IST) | Merged (PST) | Merged (IST) | Minutes open | Lines changed | Nexus-built |
| --- | --- | --- | --- | --- | --- | ---: | ---: | --- |
| [#1](https://github.com/wicolian/untl/pull/1) | Show how one Untl workspace runs temporary apps | Dec 15 02:31 | Dec 15 16:01 | Dec 15 02:44 | Dec 15 16:14 | 13.2 | 1,484 | no |
| [#2](https://github.com/wicolian/untl/pull/2) | Run a temporary review room and keep the results after it closes | Dec 16 08:50 | Dec 16 22:20 | Dec 16 09:15 | Dec 16 22:45 | 25.2 | 14,832 | no |
| [#3](https://github.com/wicolian/untl/pull/3) | Build custom apps from selected fields and reuse them as skills | Dec 16 08:50 | Dec 16 22:20 | Dec 16 09:15 | Dec 16 22:45 | 25.2 | 9,057 | no |
| [#4](https://github.com/wicolian/untl/pull/4) | Run temporary apps on AWS and approve launches in Slack | Dec 16 08:50 | Dec 16 22:20 | Dec 16 09:15 | Dec 16 22:45 | 25.1 | 7,501 | no |
| [#6](https://github.com/wicolian/untl/pull/6) | Sign up for a hosted workspace or try Untl for 24 hours | Dec 16 09:37 | Dec 16 23:07 | Dec 16 09:39 | Dec 16 23:09 | 1.4 | 2,046 | no |
| [#7](https://github.com/wicolian/untl/pull/7) | Give a temporary agent an exclusive job, an end condition and a scorecard | Dec 16 09:37 | Dec 16 23:07 | Dec 16 09:39 | Dec 16 23:09 | 1.4 | 2,170 | no |
| [#8](https://github.com/wicolian/untl/pull/8) | Open Studio and the live demo from the Untl homepage | Dec 16 09:38 | Dec 16 23:08 | Dec 16 09:39 | Dec 16 23:09 | 1.3 | 88 | no |
| [#10](https://github.com/wicolian/untl/pull/10) | Archive expired apps even when nobody reopens Studio | Dec 16 09:58 | Dec 16 23:28 | Dec 16 09:59 | Dec 16 23:29 | 0.7 | 456 | no |
| [#11](https://github.com/wicolian/untl/pull/11) | Let one agent claim work and another recover it after a timeout | Dec 16 10:26 | Dec 16 23:56 | Dec 16 10:27 | Dec 16 23:57 | 0.7 | 563 | no |
| [#12](https://github.com/wicolian/untl/pull/12) | Reuse sign-offs stored inside a closed app’s result table | Dec 16 10:45 | Dec 17 00:15 | Dec 16 10:46 | Dec 17 00:16 | 1.5 | 85 | no |
| [#13](https://github.com/wicolian/untl/pull/13) | Show “1 row” when a checklist has a single result | Dec 16 11:04 | Dec 17 00:34 | Dec 16 11:04 | Dec 17 00:34 | 0.4 | 54 | no |
| [#14](https://github.com/wicolian/untl/pull/14) | Allow private Untl commands in one invited Slack channel | Dec 16 12:00 | Dec 17 01:30 | Dec 16 12:01 | Dec 17 01:31 | 0.8 | 101 | no |
| [#15](https://github.com/wicolian/untl/pull/15) | Turn a connected product view into a working sales preview | Dec 16 12:37 | Dec 17 02:07 | Dec 16 12:38 | Dec 17 02:08 | 0.8 | 3,610 | no |
| [#16](https://github.com/wicolian/untl/pull/16) | Ask for a new Slack approval when product data changes | Dec 16 12:58 | Dec 17 02:28 | Dec 16 12:59 | Dec 17 02:29 | 0.7 | 172 | no |
| [#17](https://github.com/wicolian/untl/pull/17) | feat: give each signed-in participant their own records and results | Dec 16 13:46 | Dec 17 03:16 | Dec 16 13:47 | Dec 17 03:17 | 0.8 | 2,848 | no |
| [#18](https://github.com/wicolian/untl/pull/18) | feat: review suggested data changes inside your own product | Dec 16 14:11 | Dec 17 03:41 | Dec 16 14:12 | Dec 17 03:42 | 1 | 1,031 | no |
| [#19](https://github.com/wicolian/untl/pull/19) | feat: compose shadcn/ui data apps from approved fields | Dec 16 14:32 | Dec 17 04:02 | Dec 16 14:33 | Dec 17 04:03 | 0.7 | 1,418 | no |
| [#20](https://github.com/wicolian/untl/pull/20) | feat: review suggested relationships before linking datasets | Dec 16 14:42 | Dec 17 04:12 | Dec 16 14:43 | Dec 17 04:13 | 0.8 | 421 | no |
| [#21](https://github.com/wicolian/untl/pull/21) | feat: preview closed results before sending them to Google Sheets | Dec 16 15:07 | Dec 17 04:37 | Dec 16 15:08 | Dec 17 04:38 | 0.8 | 1,499 | no |
| [#22](https://github.com/wicolian/untl/pull/22) | feat: resume unfinished worker tasks from verified checkpoints | Dec 16 15:27 | Dec 17 04:57 | Dec 16 15:28 | Dec 17 04:58 | 0.6 | 1,444 | no |
| [#23](https://github.com/wicolian/untl/pull/23) | fix: show cancelled tasks as soon as a stand-in retires | Dec 16 15:34 | Dec 17 05:04 | Dec 16 15:35 | Dec 17 05:05 | 0.7 | 43 | no |
| [#24](https://github.com/wicolian/untl/pull/24) | feat: privately replay each participant view before launch | Dec 16 15:56 | Dec 17 05:26 | Dec 16 15:57 | Dec 17 05:27 | 0.5 | 1,480 | no |
| [#25](https://github.com/wicolian/untl/pull/25) | feat: share component layouts across workspaces without sending data | Dec 16 16:11 | Dec 17 05:41 | Dec 16 16:12 | Dec 17 05:42 | 0.5 | 899 | no |
| [#26](https://github.com/wicolian/untl/pull/26) | feat: serve assigned apps at verified HTTPS addresses | Dec 16 16:28 | Dec 17 05:58 | Dec 16 16:29 | Dec 17 05:59 | 0.5 | 954 | no |
| [#27](https://github.com/wicolian/untl/pull/27) | fix: distinguish a DNS outage from an expired assignment | Dec 16 16:45 | Dec 17 06:15 | Dec 16 16:46 | Dec 17 06:16 | 0.4 | 129 | no |
| [#28](https://github.com/wicolian/untl/pull/28) | feat: let workspace owners export and expire closed app archives | Dec 16 17:05 | Dec 17 06:35 | Dec 16 17:06 | Dec 17 06:36 | 0.5 | 1,099 | no |
| [#29](https://github.com/wicolian/untl/pull/29) | feat: count stock privately and close after the final recount | Dec 16 17:29 | Dec 17 06:59 | Dec 16 17:30 | Dec 17 07:00 | 0.4 | 1,647 | no |
| [#30](https://github.com/wicolian/untl/pull/30) | Show Nexus receipts in Studio and on a Nexus screen | Dec 16 20:23 | Dec 17 09:53 | Dec 16 20:25 | Dec 17 09:55 | 1.6 | 776 | yes |
| [#31](https://github.com/wicolian/untl/pull/31) | Give the hosted demo a durable Nexus allowance and an SSM key | Dec 16 20:36 | Dec 17 10:06 | Dec 16 20:39 | Dec 17 10:09 | 3.4 | 622 | yes |
| [#32](https://github.com/wicolian/untl/pull/32) | Add a judge path, Nexus usage notes and the submission overview | Dec 16 20:42 | Dec 17 10:12 | Dec 16 20:45 | Dec 17 10:15 | 2.2 | 54 | yes |
| [#33](https://github.com/wicolian/untl/pull/33) | Show the reported cost on Nexus receipts | Dec 16 21:10 | Dec 17 10:40 | Dec 16 21:12 | Dec 17 10:42 | 1.5 | 74 | yes |
| [#34](https://github.com/wicolian/untl/pull/34) | Summarize app results with Nexus Auto | Dec 16 21:20 | Dec 17 10:50 | Dec 16 21:21 | Dec 17 10:51 | 1.1 | 531 | yes |
| [#35](https://github.com/wicolian/untl/pull/35) | Show the app error line and fix with Nexus from Studio | Dec 16 21:27 | Dec 17 10:57 | Dec 16 21:28 | Dec 17 10:58 | 1 | 51 | yes |
| [#36](https://github.com/wicolian/untl/pull/36) | Add starter prompts to New app for a new workspace | Dec 16 21:36 | Dec 17 11:06 | Dec 16 21:37 | Dec 17 11:07 | 0.9 | 124 | yes |
| [#37](https://github.com/wicolian/untl/pull/37) | Add a demo smoke test for the judge path | Dec 16 21:42 | Dec 17 11:12 | Dec 16 21:43 | Dec 17 11:13 | 1.1 | 239 | yes |
| [#38](https://github.com/wicolian/untl/pull/38) | Fill Nexus usage facts and document round 2 features | Dec 16 21:45 | Dec 17 11:15 | Dec 16 21:48 | Dec 17 11:18 | 2.2 | 15 | yes |
| [#39](https://github.com/wicolian/untl/pull/39) | Ask about results with Nexus Auto | Dec 16 21:53 | Dec 17 11:23 | Dec 16 21:53 | Dec 17 11:23 | 0.8 | 386 | yes |
| [#40](https://github.com/wicolian/untl/pull/40) | Add a Translate menu under Revise using Nexus Auto | Dec 16 22:05 | Dec 17 11:35 | Dec 16 22:06 | Dec 17 11:36 | 1.3 | 106 | yes |
| [#41](https://github.com/wicolian/untl/pull/41) | Give signed-up accounts a small Nexus allowance | Dec 16 22:13 | Dec 17 11:43 | Dec 16 22:14 | Dec 17 11:44 | 1.2 | 117 | yes |
| [#42](https://github.com/wicolian/untl/pull/42) | Add round 3 features to README and submission text | Dec 16 22:17 | Dec 17 11:47 | Dec 16 22:18 | Dec 17 11:48 | 1 | 4 | yes |
| [#43](https://github.com/wicolian/untl/pull/43) | Retry Nexus calls once and show a plain busy line | Dec 16 22:22 | Dec 17 11:52 | Dec 16 22:26 | Dec 17 11:56 | 3.6 | 297 | yes |
| [#44](https://github.com/wicolian/untl/pull/44) | Walk the judge path and fix layout rough spots | Dec 16 22:43 | Dec 17 12:13 | Dec 16 22:44 | Dec 17 12:14 | 1.3 | 28 | yes |
| [#45](https://github.com/wicolian/untl/pull/45) | Docs: final Nexus call count and dashboard tokens | Dec 16 22:47 | Dec 17 12:17 | Dec 16 22:48 | Dec 17 12:18 | 1 | 10 | yes |
| [#46](https://github.com/wicolian/untl/pull/46) | Add an owner results report with print and CSV download | Dec 16 23:18 | Dec 17 12:48 | Dec 16 23:20 | Dec 17 12:50 | 2 | 915 | yes |
| [#47](https://github.com/wicolian/untl/pull/47) | Let a permitted agent draft apps for its owner | Dec 16 23:27 | Dec 17 12:57 | Dec 16 23:29 | Dec 17 12:59 | 2 | 1,207 | yes |
| [#49](https://github.com/wicolian/untl/pull/49) | Run a closed app again with fields and audience prefilled | Dec 16 23:29 | Dec 17 12:59 | Dec 16 23:53 | Dec 17 13:23 | 23.8 | 1,337 | yes |
| [#51](https://github.com/wicolian/untl/pull/51) | Add the agent quick start, packaged skill and attack tests | Dec 16 23:29 | Dec 17 12:59 | Dec 16 23:49 | Dec 17 13:19 | 19.2 | 837 | yes |
| [#52](https://github.com/wicolian/untl/pull/52) | Add a resumable generator evaluation script and baseline | Dec 16 23:34 | Dec 17 13:04 | Dec 16 23:36 | Dec 17 13:06 | 1.4 | 2,959 | yes |
| [#53](https://github.com/wicolian/untl/pull/53) | Dark theme and keyboard fixes on the judge path | Dec 16 23:37 | Dec 17 13:07 | Dec 16 23:38 | Dec 17 13:08 | 0.7 | 176 | yes |
| [#54](https://github.com/wicolian/untl/pull/54) | Show live build progress with elapsed time and cancel | Dec 16 23:38 | Dec 17 13:08 | Dec 16 23:38 | Dec 17 13:08 | 0.8 | 510 | yes |
| [#55](https://github.com/wicolian/untl/pull/55) | Compare and keep draft versions across reloads | Dec 16 23:38 | Dec 17 13:08 | Dec 16 23:43 | Dec 17 13:13 | 5.4 | 855 | yes |
| [#56](https://github.com/wicolian/untl/pull/56) | Polish guest page loading, offline, save and closed states | Dec 16 23:38 | Dec 17 13:08 | Dec 16 23:48 | Dec 17 13:18 | 10.6 | 222 | yes |
| [#57](https://github.com/wicolian/untl/pull/57) | Search past results and ask about matching rows | Dec 16 23:42 | Dec 17 13:12 | Dec 16 23:49 | Dec 17 13:19 | 6.2 | 1,310 | yes |
| [#59](https://github.com/wicolian/untl/pull/59) | Fix emoji truncation, Nexus budget leak, state size check and remove double click | Dec 16 23:57 | Dec 17 13:27 | Dec 17 00:18 | Dec 17 13:48 | 20.7 | 322 | yes |
| [#60](https://github.com/wicolian/untl/pull/60) | Use plain words in Studio and show clear next steps on a local server | Dec 16 23:57 | Dec 17 13:27 | Dec 16 23:58 | Dec 17 13:28 | 0.8 | 60 | yes |
| [#61](https://github.com/wicolian/untl/pull/61) | Retry Nexus app generation on validation failures with a no-server fallback | Dec 17 00:00 | Dec 17 13:30 | Dec 17 00:05 | Dec 17 13:35 | 4.1 | 694 | yes |
| [#62](https://github.com/wicolian/untl/pull/62) | Lazy load screens and cache static assets | Dec 17 00:04 | Dec 17 13:34 | Dec 17 00:17 | Dec 17 13:47 | 13.9 | 626 | yes |
| [#63](https://github.com/wicolian/untl/pull/63) | Say No saves yet before the first save | Dec 17 00:04 | Dec 17 13:34 | Dec 17 00:05 | Dec 17 13:35 | 1.3 | 6 | yes |
| [#64](https://github.com/wicolian/untl/pull/64) | Make README and submission short for judges | Dec 17 00:18 | Dec 17 13:48 | Dec 17 00:38 | Dec 17 14:08 | 20.3 | 478 | yes |
| [#65](https://github.com/wicolian/untl/pull/65) | Fix the demo landing line and give the local Nexus limit a next step | Dec 17 00:20 | Dec 17 13:50 | Dec 17 00:22 | Dec 17 13:52 | 2.4 | 62 | yes |
| [#66](https://github.com/wicolian/untl/pull/66) | Add eight ready-made starter apps to My skills | Dec 17 00:23 | Dec 17 13:53 | Dec 17 00:25 | Dec 17 13:55 | 2.8 | 3,267 | yes |
| [#67](https://github.com/wicolian/untl/pull/67) | Show plain names, linked rows and an at-a-glance report | Dec 17 00:24 | Dec 17 13:54 | Dec 17 00:28 | Dec 17 13:58 | 4.1 | 1,078 | yes |
| [#68](https://github.com/wicolian/untl/pull/68) | Measure hosted and normal generation and align the generation prompt | Dec 17 00:27 | Dec 17 13:57 | Dec 17 00:33 | Dec 17 14:03 | 6.2 | 10,069 | yes |
| [#69](https://github.com/wicolian/untl/pull/69) | Serve precompressed runtime static files | Dec 17 00:30 | Dec 17 14:00 | Dec 17 00:32 | Dec 17 14:02 | 2.1 | 125 | yes |
| [#70](https://github.com/wicolian/untl/pull/70) | Retry Nexus output limit once and tidy At a glance columns | Dec 17 00:35 | Dec 17 14:05 | Dec 17 00:38 | Dec 17 14:08 | 2.7 | 135 | yes |
| [#71](https://github.com/wicolian/untl/pull/71) | Benchmark saved skill reuse against generating again | Dec 17 02:01 | Dec 17 15:31 | Dec 17 02:03 | Dec 17 15:33 | 2.1 | 523 | yes |
| [#72](https://github.com/wicolian/untl/pull/72) | Give Nexus limit notices accurate next steps on every screen | Dec 17 02:04 | Dec 17 15:34 | Dec 17 02:06 | Dec 17 15:36 | 1.2 | 179 | yes |
| [#73](https://github.com/wicolian/untl/pull/73) | Show server errors in the agent client and refresh drafts on focus | Dec 17 02:08 | Dec 17 15:38 | Dec 17 02:10 | Dec 17 15:40 | 1.4 | 34 | yes |
| [#74](https://github.com/wicolian/untl/pull/74) | Check generated apps in the preview and auto-fix once | Dec 17 02:10 | Dec 17 15:40 | Dec 17 02:25 | Dec 17 15:55 | 15 | 1,226 | yes |
| [#75](https://github.com/wicolian/untl/pull/75) | Keep visible keyboard focus through build, launch and close in dark theme | Dec 17 02:18 | Dec 17 15:48 | Dec 17 02:39 | Dec 17 16:09 | 21.3 | 119 | yes |
| [#76](https://github.com/wicolian/untl/pull/76) | Move the frame boot script out of Frame and test it in a vm | Dec 17 02:30 | Dec 17 16:00 | Dec 17 02:33 | Dec 17 16:03 | 3.3 | 361 | yes |
| [#77](https://github.com/wicolian/untl/pull/77) | Document the preview check and automatic fix in short form | Dec 17 02:33 | Dec 17 16:03 | Dec 17 02:36 | Dec 17 16:06 | 2.3 | 16 | yes |
| [#78](https://github.com/wicolian/untl/pull/78) | Publish second generation evaluation and keep instructions unchanged | Dec 17 02:39 | Dec 17 16:09 | Dec 17 02:47 | Dec 17 16:17 | 8 | 19,702 | yes |
| [#79](https://github.com/wicolian/untl/pull/79) | Raise guest runtime and studio concurrency limits for visitors | Dec 17 02:47 | Dec 17 16:17 | Dec 17 02:47 | Dec 17 16:17 | 0.4 | 90 | yes |
| [#80](https://github.com/wicolian/untl/pull/80) | Measure Fix with Nexus repair on broken generated apps | Dec 17 02:50 | Dec 17 16:20 | Dec 17 02:52 | Dec 17 16:22 | 2 | 5,107 | yes |
| [#81](https://github.com/wicolian/untl/pull/81) | Update the final Nexus build numbers in the submission | Dec 17 02:55 | Dec 17 16:25 | Dec 17 02:55 | Dec 17 16:25 | 0.1 | 2 | no |
| [#82](https://github.com/wicolian/untl/pull/82) | Raise hosted daily Nexus allowance to 300 and add builder burst check | Dec 17 04:47 | Dec 17 18:17 | Dec 17 04:52 | Dec 17 18:22 | 5 | 494 | yes |
| [#83](https://github.com/wicolian/untl/pull/83) | Keep earlier Nexus answers apart from updated results | Dec 17 05:20 | Dec 17 18:50 | Dec 17 05:42 | Dec 17 19:12 | 22.4 | 380 | no |
| [#84](https://github.com/wicolian/untl/pull/84) | Catch startup writes before sharing a generated app | Dec 17 05:25 | Dec 17 18:55 | Dec 17 07:05 | Dec 17 20:35 | 99.3 | 19,786 | no |
| [#85](https://github.com/wicolian/untl/pull/85) | Fetch the latest live votes for JSON and CSV downloads | Dec 17 05:29 | Dec 17 18:59 | Dec 17 05:43 | Dec 17 19:13 | 13.8 | 82 | no |
| [#86](https://github.com/wicolian/untl/pull/86) | Keep the current draft when returning from Nexus | Dec 17 05:33 | Dec 17 19:03 | Dec 17 05:43 | Dec 17 19:13 | 9.9 | 84 | no |
| [#87](https://github.com/wicolian/untl/pull/87) | Show the replies and reported usage behind Nexus receipts | Dec 17 05:36 | Dec 17 19:06 | Dec 17 05:43 | Dec 17 19:13 | 6.9 | 68 | no |
| [#88](https://github.com/wicolian/untl/pull/88) | UNTL-38 Let participants delegate one assigned task with evidence | Dec 17 05:53 | Dec 17 19:23 | Dec 17 06:06 | Dec 17 19:36 | 13.1 | 1,162 | no |
| [#89](https://github.com/wicolian/untl/pull/89) | UNTL-45 and UNTL-86 Scope MCP jobs to one draft and require owner approval | Dec 17 06:03 | Dec 17 19:33 | Dec 17 06:06 | Dec 17 19:36 | 3.9 | 576 | no |
| [#90](https://github.com/wicolian/untl/pull/90) | Keep settings on run again and plan recurring jobs | Dec 17 07:05 | Dec 17 20:35 | Dec 17 07:18 | Dec 17 20:48 | 13.5 | 1,028 | yes |
| [#91](https://github.com/wicolian/untl/pull/91) | Keep searchable decision history with evidence rows | Dec 17 07:15 | Dec 17 20:45 | Dec 17 07:22 | Dec 17 20:52 | 7.1 | 1,003 | yes |
| [#92](https://github.com/wicolian/untl/pull/92) | Add signed stand-in webhooks, recovery watch and handback receipt | Dec 17 07:17 | Dec 17 20:47 | Dec 17 07:46 | Dec 17 21:16 | 29.7 | 1,359 | yes |
| [#93](https://github.com/wicolian/untl/pull/93) | Count prompt and completion tokens and participant actions in reuse benchmark | Dec 17 07:17 | Dec 17 20:47 | Dec 17 07:18 | Dec 17 20:48 | 1.4 | 234 | yes |
| [#94](https://github.com/wicolian/untl/pull/94) | Add stand-in comparison, typed baseline costs and keep-or-tool decision | Dec 17 07:23 | Dec 17 20:53 | Dec 17 07:47 | Dec 17 21:17 | 23.1 | 954 | yes |
| [#95](https://github.com/wicolian/untl/pull/95) | Learn a stand-in tool shadow and freeze proven no-model rules | Dec 17 07:31 | Dec 17 21:01 | Dec 17 07:47 | Dec 17 21:17 | 15.9 | 668 | yes |
| [#96](https://github.com/wicolian/untl/pull/96) | Design opt-in shared scorecards with suppression rule | Dec 17 07:47 | Dec 17 21:17 | Dec 17 08:17 | Dec 17 21:47 | 29.8 | 51 | yes |
| [#97](https://github.com/wicolian/untl/pull/97) | Add synthetic evidence, commitments and sample settlement charges | Dec 17 07:48 | Dec 17 21:18 | Dec 17 08:17 | Dec 17 21:47 | 28.9 | 1,153 | yes |
| [#98](https://github.com/wicolian/untl/pull/98) | Fair per-workspace build slots and limits and cost notes | Dec 17 07:55 | Dec 17 21:25 | Dec 17 08:10 | Dec 17 21:40 | 14.4 | 315 | yes |
| [#99](https://github.com/wicolian/untl/pull/99) | Add a local recovery check and a health route | Dec 17 08:06 | Dec 17 21:36 | Dec 17 08:10 | Dec 17 21:40 | 4.1 | 514 | yes |
| [#100](https://github.com/wicolian/untl/pull/100) | Add checker version 5 rescore mode and publish re-scored round three numbers | Dec 17 08:13 | Dec 17 21:43 | Dec 17 08:16 | Dec 17 21:46 | 3 | 20,862 | yes |
| [#101](https://github.com/wicolian/untl/pull/101) | Add a watch supervisor command to the agent CLI | Dec 17 08:15 | Dec 17 21:45 | Dec 17 08:19 | Dec 17 21:49 | 3.9 | 221 | yes |
| [#102](https://github.com/wicolian/untl/pull/102) | Add time-limited access links and in-page reminders with consent | Dec 17 08:25 | Dec 17 21:55 | Dec 17 08:57 | Dec 17 22:27 | 31.9 | 2,323 | yes |
| [#103](https://github.com/wicolian/untl/pull/103) | Check template imports on the server and show three stock views | Dec 17 08:26 | Dec 17 21:56 | Dec 17 08:45 | Dec 17 22:15 | 18.8 | 919 | yes |
| [#104](https://github.com/wicolian/untl/pull/104) | Add reviewed live requests against approved product queries | Dec 17 08:32 | Dec 17 22:02 | Dec 17 08:45 | Dec 17 22:15 | 13.2 | 1,042 | yes |
| [#105](https://github.com/wicolian/untl/pull/105) | Add hosted plan tiers, spend limits and test-mode checkout | Dec 17 08:34 | Dec 17 22:04 | Dec 17 08:45 | Dec 17 22:15 | 11.1 | 688 | yes |
| [#106](https://github.com/wicolian/untl/pull/106) | Add forwarded check-in message, private work records and Run your own | Dec 17 08:36 | Dec 17 22:06 | Dec 17 08:57 | Dec 17 22:27 | 20.7 | 2,854 | yes |
| [#107](https://github.com/wicolian/untl/pull/107) | Add read-only post-build checks with a measured comparison | Dec 17 08:38 | Dec 17 22:08 | Dec 17 08:46 | Dec 17 22:16 | 7.2 | 808 | yes |
| [#108](https://github.com/wicolian/untl/pull/108) | Update final build numbers and credit Codex for its part | Dec 17 08:59 | Dec 17 22:29 | Dec 17 08:59 | Dec 17 22:29 | 0.2 | 8 | no |
| [#109](https://github.com/wicolian/untl/pull/109) | Compare with forms and app builders fairly and credit open source libraries | Dec 17 09:02 | Dec 17 22:32 | Dec 17 09:02 | Dec 17 22:32 | 0.1 | 8 | no |
| [#110](https://github.com/wicolian/untl/pull/110) | Say on the landing page that Nexus Auto is included | Dec 17 09:37 | Dec 17 23:07 | Dec 17 09:37 | Dec 17 23:07 | 0.2 | 6 | no |
| [#112](https://github.com/wicolian/untl/pull/112) | Run AI steps and up to 2,000 live records inside an app | Dec 17 10:15 | Dec 17 23:45 | Dec 17 10:28 | Dec 17 23:58 | 12.6 | 6,823 | yes |
| [#113](https://github.com/wicolian/untl/pull/113) | Show live records on the owner's page of a hosted app | Dec 17 10:35 | Dec 18 00:05 | Dec 17 10:35 | Dec 18 00:05 | 0.1 | 18 | no |
| [#114](https://github.com/wicolian/untl/pull/114) | Add app assistant, window.untl.ask and embed script | Dec 17 10:41 | Dec 18 00:11 | Dec 17 11:01 | Dec 18 00:31 | 20.2 | 3,536 | yes |
| [#115](https://github.com/wicolian/untl/pull/115) | App as one .untl.html file with projects, versions, release and agent pull and push | Dec 17 10:52 | Dec 18 00:22 | Dec 17 11:43 | Dec 18 01:13 | 51.2 | 5,495 | yes |
| [#116](https://github.com/wicolian/untl/pull/116) | Add voice input: speak to any app in any language | Dec 17 11:26 | Dec 18 00:56 | Dec 17 11:32 | Dec 18 01:02 | 6.5 | 2,278 | yes |
| [#117](https://github.com/wicolian/untl/pull/117) | Record only after a real press | Dec 17 11:33 | Dec 18 01:03 | Dec 17 11:33 | Dec 18 01:03 | 0.2 | 48 | no |
| [#118](https://github.com/wicolian/untl/pull/118) | Release to open hosted apps and serve the git bundle | Dec 17 11:50 | Dec 18 01:20 | Dec 17 11:51 | Dec 18 01:21 | 0.1 | 47 | no |
| [#119](https://github.com/wicolian/untl/pull/119) | Assistant reads the whole app, launch switch and sites, embed example page | Dec 17 11:53 | Dec 18 01:23 | Dec 17 12:12 | Dec 18 01:42 | 19.8 | 1,132 | yes |
| [#120](https://github.com/wicolian/untl/pull/120) | Save every record when many guests write at once, keep Launch in view | Dec 17 11:59 | Dec 18 01:29 | Dec 17 11:59 | Dec 18 01:29 | 0.1 | 187 | no |
| [#121](https://github.com/wicolian/untl/pull/121) | Keep page code out of the app record so guest saves stay cheap | Dec 17 12:07 | Dec 18 01:37 | Dec 17 12:07 | Dec 18 01:37 | 0.1 | 161 | no |
| [#122](https://github.com/wicolian/untl/pull/122) | Make the example page look like another product | Dec 17 12:17 | Dec 18 01:47 | Dec 17 12:17 | Dec 18 01:47 | 0.1 | 294 | no |
| [#123](https://github.com/wicolian/untl/pull/123) | Three-entry menu, new start screen, templates, apps and settings pages | Dec 17 12:19 | Dec 18 01:49 | Dec 17 12:31 | Dec 18 02:01 | 12.2 | 2,741 | yes |
| [#124](https://github.com/wicolian/untl/pull/124) | One full-window editor for drafts and live apps | Dec 17 12:26 | Dec 18 01:56 | Dec 17 13:05 | Dec 18 02:35 | 39.2 | 8,246 | no |
| [#125](https://github.com/wicolian/untl/pull/125) | Let the hosted Studio read the voice key | Dec 17 12:36 | Dec 18 02:06 | Dec 17 12:36 | Dec 18 02:06 | 0.2 | 6 | no |
| [#126](https://github.com/wicolian/untl/pull/126) | Give apps hands: GitHub, notes and Slack tools | Dec 17 12:54 | Dec 18 02:24 | Dec 17 13:49 | Dec 18 03:19 | 55 | 4,199 | no |
| [#127](https://github.com/wicolian/untl/pull/127) | Build real React apps in a microVM sandbox | Dec 17 13:35 | Dec 18 03:05 | Dec 17 13:37 | Dec 18 03:07 | 1.2 | 7,236 | no |
| [#128](https://github.com/wicolian/untl/pull/128) | Build apps as React projects with an agent that writes, builds and fixes them | Dec 17 14:03 | Dec 18 03:33 | Dec 17 14:04 | Dec 18 03:34 | 1.3 | 3,691 | no |
| [#129](https://github.com/wicolian/untl/pull/129) | Log the headers of a refused browser request | Dec 17 14:12 | Dec 18 03:42 | Dec 17 14:12 | Dec 18 03:42 | 0.1 | 11 | no |
| [#130](https://github.com/wicolian/untl/pull/130) | Show a plain message when GitHub sends a person back to Untl | Dec 17 14:13 | Dec 18 03:43 | Dec 17 14:13 | Dec 18 03:43 | 0.4 | 67 | no |
| [#131](https://github.com/wicolian/untl/pull/131) | Trust an exact Origin match over Sec-Fetch-Site | Dec 17 14:17 | Dec 18 03:47 | Dec 17 14:17 | Dec 18 03:47 | 0.1 | 10 | no |
| [#132](https://github.com/wicolian/untl/pull/132) | Start each voice limit batch in a fresh minute in the test | Dec 17 14:22 | Dec 18 03:52 | Dec 17 14:22 | Dec 18 03:52 | 0.1 | 10 | no |
| [#133](https://github.com/wicolian/untl/pull/133) | Fix app record counts, change a live end time, and harden Safari paths | Dec 17 14:39 | Dec 18 04:09 | Dec 17 14:40 | Dec 18 04:10 | 0.8 | 745 | yes |
| [#134](https://github.com/wicolian/untl/pull/134) | Answer questions in the editor chat without making a new version | Dec 17 22:45 | Dec 18 12:15 | Dec 17 22:46 | Dec 18 12:16 | 0.8 | 953 | yes |
| [#135](https://github.com/wicolian/untl/pull/135) | Build real GitHub PR review bots from the React builder | Dec 17 22:46 | Dec 18 12:16 | Dec 17 22:50 | Dec 18 12:20 | 3.5 | 399 | yes |
| [#136](https://github.com/wicolian/untl/pull/136) | Give every app its own tables and server functions | Dec 18 04:27 | Dec 18 17:57 | Dec 18 04:28 | Dec 18 17:58 | 1.1 | 3,157 | yes |
| [#137](https://github.com/wicolian/untl/pull/137) | Let the runtime check server functions on hosted launch | Dec 18 04:41 | Dec 18 18:11 | Dec 18 04:41 | Dec 18 18:11 | 0.1 | 5 | no |
| [#138](https://github.com/wicolian/untl/pull/138) | Let the runtime read app table rows in one batch | Dec 18 04:46 | Dec 18 18:16 | Dec 18 04:46 | Dec 18 18:16 | 0.1 | 2 | no |
| [#139](https://github.com/wicolian/untl/pull/139) | Self-host Untl on any cloud: one image, docker compose, Helm | Dec 18 04:53 | Dec 18 18:23 | Dec 18 08:56 | Dec 18 22:26 | 243.1 | 1,329 | no |
| [#140](https://github.com/wicolian/untl/pull/140) | Connect apps to Postgres, internal HTTP APIs and Jira | Dec 18 04:54 | Dec 18 18:24 | Dec 18 09:11 | Dec 18 22:41 | 256.3 | 3,930 | yes |
| [#141](https://github.com/wicolian/untl/pull/141) | Make clippy pass on app tables code | Dec 18 05:00 | Dec 18 18:30 | Dec 18 05:00 | Dec 18 18:30 | 0.1 | 17 | no |
| [#142](https://github.com/wicolian/untl/pull/142) | Give every built app a modern design kit, searchable by the builder | Dec 18 05:03 | Dec 18 18:33 | Dec 18 05:09 | Dec 18 18:39 | 5.1 | 8,061 | no |
| [#143](https://github.com/wicolian/untl/pull/143) | Give clearer chat answers on empty data and keep sound tags out of voice text | Dec 18 06:29 | Dec 18 19:59 | Dec 18 06:30 | Dec 18 20:00 | 1.2 | 4 | no |
| [#144](https://github.com/wicolian/untl/pull/144) | Add the Business map: one map of sources, objects, apps and access | Dec 18 12:54 | Dec 19 02:24 | Dec 18 13:15 | Dec 19 02:45 | 20.6 | 3,430 | no |
| [#145](https://github.com/wicolian/untl/pull/145) | Rewrite the landing page around the business map | Dec 18 12:56 | Dec 19 02:26 | Dec 18 13:17 | Dec 19 02:47 | 21 | 1,379 | yes |
| [#146](https://github.com/wicolian/untl/pull/146) | Serve a link app on the owner's own subdomain, with email sign-in | Dec 18 13:51 | Dec 19 03:21 | Dec 18 15:08 | Dec 19 04:38 | 77.5 | 4,260 | draft |
| [#147](https://github.com/wicolian/untl/pull/147) | Tell one true story for judges in README, docs and the site | Dec 18 23:22 | Dec 19 12:52 | Dec 18 23:23 | Dec 19 12:53 | 1.2 | 241 | no |
| [#148](https://github.com/wicolian/untl/pull/148) | Seed new demo workspaces with a small sample company | Dec 18 23:26 | Dec 19 12:56 | Dec 18 23:33 | Dec 19 13:03 | 6.5 | 440 | no |
| [#149](https://github.com/wicolian/untl/pull/149) | Link connected lists right on the Business map | Dec 18 23:47 | Dec 19 13:17 | Dec 19 00:05 | Dec 19 13:35 | 17.8 | 1,249 | no |
| [#150](https://github.com/wicolian/untl/pull/150) | [after submission] Business map owns one shared store for business objects (step 1: self-host) | Dec 19 00:28 | Dec 19 13:58 | Dec 19 07:47 | Dec 19 21:17 | 439.1 | 4,182 | no |
| [#151](https://github.com/wicolian/untl/pull/151) | Studio: shadcn foundation, one-click map links, assistant-ui build chat, analytics | Dec 19 08:10 | Dec 19 21:40 | Dec 19 09:06 | Dec 19 22:36 | 56.1 | 11,733 | no |
| [#152](https://github.com/wicolian/untl/pull/152) | Serve folder pages and a 404 page on untl.fyi (adopt landing in Terraform) | Dec 19 09:12 | Dec 19 22:42 | Dec 19 09:15 | Dec 19 22:45 | 3 | 36 | no |
| [#153](https://github.com/wicolian/untl/pull/153) | Judge copy: SES granted, full connector list, clear license line, cost per app table | Dec 19 09:22 | Dec 19 22:52 | Dec 19 09:22 | Dec 19 22:52 | 0.5 | 23 | no |
<!-- build-log:prs:end -->

## Totals

<!-- build-log:totals:start -->
| Measure | Value |
| --- | --- |
| Merged pull requests | 147 |
| Nexus-built pull requests | 79 |
| Nexus-built share | 54% |
| First commit | Dec 15 02:05 PST / Dec 15 15:35 IST |
| First merge | Dec 15 02:44 PST / Dec 15 16:14 IST |
| Last merge in this log | Dec 19 09:22 PST / Dec 19 22:52 IST |
| Total lines changed (additions + deletions) | 266,635 |
| Median minutes from open to merge | 2.1 |
| Longest open pull request | 439.1 minutes (#150) |
<!-- build-log:totals:end -->

## Notes and limits

- Pull request numbers 5 and 9 are not pull requests. Numbers 48, 50, 58 and 111 were closed without merging. Numbers 48 and 50 were included in #51.
- The Nexus-built count (79) is the count in `docs/nexus.md` on 19 December 2026. Seven pull requests merged after that count (#147 to #153). Their bodies and commits give no Nexus attribution, so they are marked "no".
- The median time from open to merge is short because most pull requests were opened and merged in the same session, often within minutes.
- Total lines changed includes evaluation result files, generated starter apps and documentation, not only product code.
- Not checked here: whether a reviewing session added fixes to a Nexus-built branch (the `docs/nexus.md` caveat), and model call counts or cost (those are in `docs/nexus.md`).
