# Unit economics and pricing

This page shows how Untl is priced, what one workspace costs to serve, and the gross margin per plan. Every number is either measured in this repository, read from the stack in `infra/*.tf`, an AWS or Stripe list price, or an assumption. Each assumption is labelled **(A)**. There are no customers yet: nothing here is revenue or a customer figure.

## Plans

One **AI build** is one host-paid Nexus call: a guided plan, a guide answer, an app generation or a background build. Templates, saved skills, published apps and bring-your-own-key calls are not AI builds and never stop at a limit.

| Plan | Price | AI builds included | Default monthly AI spend ceiling | What you get |
|---|---|---|---|---|
| Pilot | Free for 14 days | 50 | $1.00 | Business map, templates, skills, published apps |
| Team | $29 per workspace per month | 500 a month | $10.00 | Own subdomain, embeds, shared objects across apps |
| Scale | $199 per workspace per month | 2,000 a month | $40.00 | Self-host license, higher caps, SSO (coming) |

Why per workspace: one workspace is one Business map, and the map is what the customer keeps paying for while apps come and go. Per-seat pricing would tax the guests who fill in apps, and they are the reason the app exists.

Why these caps: the included AI builds cover a team that builds a few apps a week. The spend ceiling stops a runaway loop before it costs more than the plan earns (see "Spend controls").

The Pilot clock starts at the first AI build, not at sign-up, so a workspace that only explores templates does not lose its trial.

## What one AI build costs

| Item | Cost | Source |
|---|---|---|
| One app generation (Nexus Auto, one model call) | $0.007 | Measured: median $0.0068 to $0.0082 per generation in [benchmarks.md](benchmarks.md); about $0.007 per app in [eval/README.md](eval/README.md) |
| One background build | $0.035 | **(A)** 5 model calls at the measured $0.007. Not measured in this repository yet. |
| One AI step inside a published app | $0.00011 | Measured: 10 calls cost $0.0011 in [guides.md](guides.md) (checks section) |

**(A) Mix:** 80% of AI builds are single calls (plan, guide, generation) and 20% are background builds. Average cost per AI build: 0.8 × $0.007 + 0.2 × $0.035 = **$0.0126**.

The operator meters spend in call units so the ceiling is conservative: 1 cent per call and 5 cents per background build (`UNTL_BILLING_CALL_CENTS`, `UNTL_BILLING_BUILD_UNITS`). That is about 1.4 times the measured cost, so the ceiling stops before the real bill reaches it.

## What one workspace costs on AWS

The hosted stack (`infra/main.tf`, `infra/operator.tf`, `infra/retirement.tf`) is serverless and runs in us-east-1: two arm64 Lambda functions at 1,024 MB (guest runtime, 10 s timeout; Studio operator, 240 s timeout for background builds), one HTTP API, three DynamoDB tables in on-demand mode, SES for sign-in codes, CloudWatch Logs. A workspace is stored as compressed chunks (up to nine of 340 KB) and read whole on each request (operator README). There is no idle cost per workspace: no server runs between requests.

Prices: DynamoDB $0.625 per million write units and $0.125 per million read units, API Gateway HTTP API $1.00 per million requests (both read from the AWS Pricing API, us-east-1, 19 Dec 2026). Lambda arm64 $0.0000133334 per GB-second and $0.20 per million requests, SES $0.10 per 1,000 emails, CloudWatch Logs $0.50 per GB ingested (AWS list prices).

**(A) An active Team workspace in a month:** 5 people, 5,000 Studio requests, 3,000 guest requests to published apps, 100 background builds, 1,500 saves, a 1 MB compressed workspace, 300 sign-in emails, 200 MB of logs.

| Line | Math | Cost |
|---|---|---|
| Studio Lambda | 5,000 × 0.8 s × 1 GB = 4,000 GB-s **(A: 0.8 s per request)** | $0.053 |
| Guest Lambda | 3,000 × 0.3 s × 1 GB = 900 GB-s **(A: 0.3 s)** | $0.012 |
| Builds, Studio + sandbox Lambda | 100 × 2 × 60 s × 1 GB = 12,000 GB-s **(A: 60 s each)** | $0.160 |
| Lambda requests | 8,200 × $0.20 / M | $0.002 |
| API Gateway | 8,000 × $1 / M | $0.008 |
| DynamoDB reads | 8,000 reads × 256 read units (1 MB / 4 KB) = 2.05 M | $0.256 |
| DynamoDB writes | 1,500 saves × 1,024 write units (1 MB / 1 KB) = 1.54 M, plus 12,000 build-progress writes | $0.968 |
| DynamoDB storage | about 20 MB with versions × $0.25 / GB | $0.005 |
| SES | 300 × $0.0001 | $0.030 |
| CloudWatch Logs | 0.2 GB × $0.50 | $0.100 |
| **Total** | | **$1.59** |

**(A) Scale workspace:** four times the Team traffic and builds: about **$6.40**. Self-hosted Scale customers run on their own AWS account and model key, so for them this line is $0.

DynamoDB writes are the largest line because a save rewrites the whole workspace. A smaller workspace costs less; the 32 MB maximum workspace would cost about 30 times more per save. That is the first thing to change at scale (write only changed chunks).

## Gross margin per plan

Stripe fees: 2.9% + $0.30 per card payment plus 0.7% for Stripe Billing subscriptions (Stripe list price, US cards).

**(A) Expected use:** a paying workspace uses 40% of its included AI builds, and its published apps run 2,000 AI steps a month (Team) or 8,000 (Scale). **Full use** means every included AI build is used.

| Per workspace per month | Team, expected | Team, full use | Scale, expected | Scale, full use |
|---|---|---|---|---|
| Price | $29.00 | $29.00 | $199.00 | $199.00 |
| AI builds | 200 × $0.0126 = $2.52 | 500 × $0.0126 = $6.30 | 800 × $0.0126 = $10.08 | 2,000 × $0.0126 = $25.20 |
| AI steps in apps | $0.22 | $0.22 | $0.88 | $0.88 |
| AWS | $1.59 | $1.59 | $6.40 | $6.40 |
| Stripe | $1.34 | $1.34 | $7.46 | $7.46 |
| **Cost to serve** | **$5.67** | **$9.45** | **$24.82** | **$39.94** |
| **Gross margin** | **80.4%** | **67.4%** | **87.5%** | **79.9%** |

Team is the entry plan and drops to 67% only when a workspace uses every included build every month; with a 50% safety buffer on the AWS line its expected margin is 77.6%. Scale carries the blended margin above 80%. Pilot costs at most $0.63 in AI (50 builds) plus about $0.80 of AWS for 14 days, so about **$1.43 per trial**: treat it as an acquisition cost.

## Spend controls

- **Per workspace, monthly:** the owner sets an AI spend ceiling in Studio Settings (default from the plan). Every host-paid model call reserves its cost against the ceiling and the monthly AI build quota in one atomic DynamoDB write before the call starts. At the ceiling, AI builds stop with a plain message; templates, saved skills and published apps keep working.
- **Account wide, daily:** all workspaces together may spend at most `UNTL_BILLING_DAILY_CENTS` (default $50) of host-paid AI per UTC day. This sits in the same transaction, so it cannot be overspent by concurrent builds.
- **Pilot:** AI builds pause 14 days after the first one.
- The existing allowances still apply on top: 20 Nexus calls per account per day, 300 per day for the whole hosted service, 5 per demo workspace, and the AI-step caps in [security.md](security.md).

## Break-even

**(A) Fixed cost: $300 a month.** Domain and DNS zones (about $1), landing site on S3 and CloudFront (about $1), CloudWatch alarms (about $5), the public demo's host-paid AI at its daily cap (300 calls × $0.007 × 30 = $63 at most), email and support tools (about $30), and $200 of other tooling. Salaries are not included.

| Fixed cost per month | Team workspaces to break even | Scale workspaces to break even |
|---|---|---|
| $300 | 300 / ($29 − $5.67) = **13** | 300 / ($199 − $24.82) = **2** |
| $5,000 **(A: one part-time engineer)** | 5,000 / $23.33 = **215** | 5,000 / $174.18 = **29** |

## What would change these numbers

- Background build cost is assumed (5 calls). Measure it with `scripts/check-hosted-build.mjs` receipts and replace the $0.035.
- Lambda duration per request is assumed. CloudWatch `Duration` for the Studio function gives the real figure.
- Nexus model prices can change. The ceiling meter (`UNTL_BILLING_CALL_CENTS`) should stay above the measured cost per call.

## Turning billing on

Billing is off unless the operator has `UNTL_BILLING=1`. Self-hosted operators and the demo never see it. To run it in Stripe test mode:

1. `UNTL_STRIPE_SECRET_KEY=... node scripts/stripe-seed.mjs` creates the Team and Scale products and prices (safe to run again) and prints `UNTL_STRIPE_PRICE_TEAM` and `UNTL_STRIPE_PRICE_SCALE`.
2. Add a Stripe webhook endpoint for `https://<app host>/api/billing/webhook` with `checkout.session.completed`, `customer.subscription.updated` and `customer.subscription.deleted`, and set its signing secret as `UNTL_STRIPE_WEBHOOK_SECRET`.
3. Set on the operator: `UNTL_BILLING=1`, `UNTL_STRIPE_SECRET_KEY`, `UNTL_STRIPE_WEBHOOK_SECRET`, `UNTL_STRIPE_PRICE_TEAM`, `UNTL_STRIPE_PRICE_SCALE`, `UNTL_APP_URL`. Optional: `UNTL_BILLING_DAILY_CENTS`, `UNTL_BILLING_CALL_CENTS`, `UNTL_BILLING_BUILD_UNITS`.

Live keys and live events are refused by the code; only Stripe test mode works today.
