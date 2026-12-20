# Untl - HackerSquad submission

## Short description

Your business map is permanent. The apps on it are temporary. Build a working app on your real data in about a minute (measured on the hosted demo), against 1 to 2 weeks of engineer time (our assumption). Each person sees only their rows. When the job is done, the app ends and the result is written back to the map. First use: a sales team runs proofs of concept on prospect data, live before lunch ends.

## Project overview

Untl connects a team's business data once and turns it into one Business map: the sources, the business objects in them (such as Customer, Order, Invoice and Ticket), how they link, and which apps use them. On the map the team builds short-lived apps with AI (Nexus Auto). Connected lists are shared by every app; each app keeps its own tables. When an app closes, its results can come back as a list. The lists stay. Apps retire.

- **User:** sales engineers at B2B software companies. Every active deal needs a working proof of concept of a missing feature on the prospect's data before the next call. The prospect signs in on the vendor's subdomain and sees only their rows.
- **Problem:** a working POC of a missing feature today takes 1 to 2 weeks of engineer time (our assumption), or one more SaaS tool that copies the data and stays after the deal is done. Someone then has to close it, move the data out and clean up.
- **Approach:** connect sources once (PostgreSQL, internal HTTP APIs, Jira, GitHub, Google Sheets, CSV or JSON, Databricks Genie, Snowflake views, plus MCP servers, Linear, PostHog, Slack channels and Fireflies call recordings), and connect HubSpot or Salesforce for the deal and its contacts. Describe the POC on the prospect's data; Nexus Auto builds it as a small React project in a build sandbox, fixes build errors and checks the first seconds in the browser. Publish it on the prospect's subdomain with email one-time-code sign-in (TXT proof, managed HTTPS certificate); the server applies the row rule to every read and write, so each person sees only their rows. The app ends on its date or when the deal stage turns Closed Won or Closed Lost, and the result goes on the deal as a HubSpot note or a completed Salesforce task. Ship it embedded with one script tag, or to agents with a short-lived token. Confirmed writes go back to Postgres, HTTP APIs, Jira and GitHub. When the app closes, its results stay on the map as a source for the next app, and the app can be saved as a skill and run again with no model call. Untl runs hosted, in your own AWS account, or self-hosted on one image.
- **Evidence:** a new app on the hosted demo takes about 1 minute (a 61 s live build on demo.untl.fyi on 20 Dec 2026). On the connected-map builder set, 12 of 12 prompts passed all six checks with a median build of 17.6 s. On the wider generator evaluation, the shipped instructions passed 52 to 56 of 72 runs (72% to 78%), and 115 of 144 (80%) in the third round; re-scored with checker version 5, all 288 third-round runs passed 241 (84%). Median build time 4.5 to 5.1 s for a one-page app and about 10 to 15 s for a React project app; about $0.007 per generated app; $0 to reuse one as a skill (docs/eval/README.md, docs/benchmarks.md).
- **Nexus and hosted allowance:** by default every builder, repair, layout, summary, question, search, translate and agent draft call uses Nexus Auto and returns a receipt with the chosen model, tokens, wall time and cost when returned. Hosted: 5 Nexus Auto calls per demo workspace, 300 per UTC day across hosted workspaces. The host key stays in SSM, never the browser, Terraform, logs or Git.

## Builders

Koushik Venkatesan, solo.

## Track

Startup.

## Coding agents

79 of the 140 merged pull requests (#30 to #145, listed in docs/nexus.md) were built mainly by Claude Code agents whose model calls all went through Fireworks Nexus Auto: 11,221 model calls, nearly all on `deepseek-v4p1-flash-1214-ultrafast`, with some on `glm-5p3`. A separate Claude session planned, reviewed, corrected and merged them. Codex built #83 to #89. Claude built the other pull requests, including the Business map (#144); the own subdomain and sign-in (#146) started from a Nexus-written draft and Claude finished it. Pull requests #1 to #29 were built with Codex and Claude, plus 38 Nexus Auto calls for core implementation drafts.

## Model option

Nexus Auto picks the model by default and the receipt names it. Model keys lets a user bring their own OpenAI, Anthropic, Google Gemini, OpenRouter, Fireworks or Vercel AI Gateway key and model, labelled as their own key.

## AI-assistance disclosure

Most of the code was written by AI coding agents (Claude Code on Nexus Auto, Claude and Codex), directed by Koushik. Tests and a live check ran with each change. The Fireworks Nexus Savings page for the account, read on 20 Dec 2026 at 17:11 IST, showed 4.84 billion tokens in 14 days and $74 of Nexus spend against an estimated $1,872 for the same work on Claude Opus 5.5 ($1,798 saved, 96%), with a 98% cache hit rate. Nexus Auto picked the model per reply, mostly DeepSeek V4.1 Flash ultrafast with some GLM 5.3. That figure covers all Nexus use on the account: builder agents, the app's own calls and the evaluation runs. Generated apps are measured in a real browser; the method, every run and the checker correction made after we saw the results are in docs/eval/README.md.

## Try it

Judges need no license: open https://demo.untl.fyi/ and choose Start a demo workspace. The 3-minute tour of 7 steps and the known limits are in README.md. A local run works out of the box with the included evaluation license, valid until 18 Jan 2027.
