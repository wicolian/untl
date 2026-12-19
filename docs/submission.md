# Untl - HackerSquad submission

## Short description

Connect business data once into one map. Spin up AI-built apps on it, ship them embedded or on your own subdomain with sign-in, and bring their results back as lists.

## Project overview

Untl connects a team's business data once and turns it into one Business map: the sources, the business objects in them (such as Customer, Order, Invoice and Ticket), how they link, and which apps use them. On the map the team builds short-lived apps with AI (Nexus Auto). Connected lists are shared by every app; each app keeps its own tables. When an app closes, its results can come back as a list. The lists stay. Apps retire.

- **User:** a startup or small business team that needs small internal or customer-facing apps on its own data, such as a support surge desk, an order review or an invoice chase. Their end users open the app inside the team's product, on the team's own subdomain, or through an agent.
- **Problem:** each small app today costs an engineer a week or two, or one more SaaS tool that copies the data and stays after the job is done. Someone then has to close it, move the data out and clean up.
- **Approach:** connect sources once (PostgreSQL, internal HTTP APIs, Jira, GitHub, Google Sheets, CSV or JSON, Databricks Genie, Snowflake views). Describe an app; Nexus Auto builds it as a small React project in a build sandbox, fixes build errors and checks the first seconds in the browser. Publish it with an end time. Ship it embedded with one script tag, on your own subdomain with email one-time-code sign-in (TXT proof, managed HTTPS certificate), or to agents with a short-lived token. Confirmed writes go back to Postgres, HTTP APIs, Jira and GitHub. When the app closes, its results stay on the map as a source for the next app, and the app can be saved as a skill and run again with no model call. Untl runs hosted, in your own AWS account, or self-hosted on one image.
- **Evidence:** 88% of generated apps (127 of 144) pass five browser checks with the corrected checker, 80% (115 of 144) before the fix; median build time 4.5 to 5.1 s for a one-page app and about 10 to 15 s for a React project app; about $0.007 per generated app; $0 to reuse one as a skill (docs/eval/README.md, docs/benchmarks.md).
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

Most of the code was written by AI coding agents (Claude Code on Nexus Auto, Claude and Codex), directed by Koushik. Tests and a live check ran with each change. The Fireworks Nexus Savings page for the account, read on 19 Dec 2026 at 12:30 IST, showed $45 of Nexus spend against an estimated $1,020 for the same work on Claude Opus 5.5 (about $975 saved), a 99% cache hit rate, and the models DeepSeek V4.1 Flash, GLM 5.3, GLM 5.3 Flash and Kimi K3.1 Pro. That figure covers all Nexus use on the account: builder agents, the app's own calls and the evaluation runs. Generated apps are measured in a real browser; the method, every run and the checker correction made after we saw the results are in docs/eval/README.md.

## Try it

Judges need no license: open https://demo.untl.fyi/ and choose Start a demo workspace. The 2-minute tour and known limits are at the top of README.md. A local run works out of the box with the included evaluation license, valid until 18 Jan 2027.
