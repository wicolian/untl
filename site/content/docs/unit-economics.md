# Unit economics

This page is for investors and operators. Buyers can see plans on the [pricing page](/pricing/). It shows how Untl is priced, what one workspace costs to serve, and the gross margin per plan. Every number is either measured in this repository, read from the stack in `infra/*.tf`, an AWS or Stripe list price, or an assumption. Each assumption is labelled **(A)**. There are no customers yet: nothing here is revenue or a customer figure.

## Plans

Untl never sells credits or seats. A workspace is metered on **active apps** (published and not ended) and **external users** (distinct signed-in end users in a UTC month). AI builds, generations and background builds are never counted or capped by a plan. The **AI spend ceiling** is a safety control, not a price, and is reported separately.

| Plan | Price | Builders | Active apps | External users a month | What you get |
|---|---|---|---|---|---|
| Pilot | Free for 14 days | 1 | 3 POCs | 10 **(A)** | Demo dataset, Business map, templates, published POCs |
| Design partner | $500 a month, price locked 12 months | 5 | 20 | 500 | Everything in Pilot, case study in exchange (copy only) |
| Team | $1,000 a month or $12,000 a year | 10 | 50 | 2,000 | Default paid plan, overage per active app and external user |
| Enterprise | From $30,000 a year | negotiated | negotiated | negotiated | SSO, audit export, self-host licence, support terms. Talk to us |

- **Design partner** is the first 10 teams. The $500 price is locked for 12 months; the exchange is a case study in copy only (no logo or quote rights beyond what the team approves).
- **Team** overage: **$25 per extra active app** and **$2 per extra external user** a month. Retool charges $8 per external user up to 250 users, so $2 is a quarter of that. $25 per active app is half of the Design partner's per-app value ($500 / 20). Both sit far above the marginal cost (about $0.05 per active app and $0.005 per external user, below), so overage carries above 99% margin and never punishes a team for a busy month.
- **Pilot** has no external user number in the plan; 10 is assumed **(A)**, enough to share a first POC with a prospect's team without turning the trial into a paid plan.
- **Enterprise** is contact only: no Stripe checkout. The "Talk to us" link opens a GitHub issue.

Why per active app and external user: a POC that closes ends on its date and stops counting the next month, so the bill follows the deal, not the headcount. Seats would tax the guests who fill in the apps, and builds or credits would reproduce the cost surprises buyers already complain about in Lovable (G2, December 2026: 52 mentions of expensive or unpredictable pricing, 46 of credits running out quickly).

## Price impact before publish

`GET /api/billing/impact?app=<id>` returns what publishing this app adds against the workspace's plan: one active app (or zero if it is already active), the number of outside users its access plan or sign-in email list invites, the current and projected counts, the included limits and the overage cost. The workspace session is required. The operator reads the counts from the workspace snapshot: `custom_apps` rows with `closed IS NULL` and `deadline > now` for active apps, and `DISTINCT site_users.email` with a sign-in in the current UTC month for external users.

## What one AI build costs

| Item | Cost | Source |
|---|---|---|
| One app generation (Nexus Auto, one model call) | $0.007 | Measured: median $0.0068 to $0.0082 per generation in [benchmarks.md](https://github.com/wicolian/untl/blob/main/docs/benchmarks.md); about $0.007 per app in [eval/README.md](https://github.com/wicolian/untl/blob/main/docs/eval/README.md) |
| One background build | $0.035 | **(A)** 5 model calls at the measured $0.007. Not measured in this repository yet. |
| One AI step inside a published app | $0.00011 | Measured: 10 calls cost $0.0011 in [guides.md](https://github.com/wicolian/untl/blob/main/docs/guides.md) (checks section) |

**(A) Mix:** 80% of AI builds are single calls (plan, guide, generation) and 20% are background builds. Average cost per AI build: 0.8 × $0.007 + 0.2 × $0.035 = **$0.0126**.

The operator meters AI spend in call units so the ceiling is conservative: 1 cent per call and 5 cents per background build (`UNTL_BILLING_CALL_CENTS`, `UNTL_BILLING_BUILD_UNITS`). That is about 1.4 times the measured cost, so the ceiling stops before the real bill reaches it.

## What one workspace costs on AWS

The hosted stack (`infra/main.tf`, `infra/operator.tf`, `infra/retirement.tf`) is serverless and runs in us-east-1: two arm64 Lambda functions at 1,024 MB (guest runtime, 10 s timeout; Studio operator, 240 s timeout for background builds), one HTTP API, three DynamoDB tables in on-demand mode, SES for sign-in codes, CloudWatch Logs. A workspace is stored as compressed chunks (up to nine of 340 KB) and read whole on each request (operator README). There is no idle cost per workspace: no server runs between requests.

Prices: DynamoDB $0.625 per million write units and $0.125 per million read units, API Gateway HTTP API $1.00 per million requests (both read from the AWS Pricing API, us-east-1, 19 Dec 2026). Lambda arm64 $0.0000133334 per GB-second and $0.20 per million requests, SES $0.10 per 1,000 emails, CloudWatch Logs $0.50 per GB ingested (AWS list prices).

**(A) A baseline workspace in a month:** 5 people, 5,000 Studio requests, 3,000 guest requests to published apps, 100 background builds, 1,500 saves, a 1 MB compressed workspace, 300 sign-in emails, 200 MB of logs.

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

**(A) Per active app a month:** 200 guest requests, 50 saves, 100 KB of storage and about 10 MB of logs: Guest Lambda $0.001, API Gateway $0.0002, DynamoDB reads $0.006, writes $0.032, storage $0.00003, logs $0.005, about **$0.044**, rounded up to **$0.05**.

**(A) Per external user a month:** 5 guest requests, 1 sign-in email and about 2 MB of logs: SES $0.0001, Guest Lambda $0.00002, API Gateway $0.000005, DynamoDB reads $0.0002, logs $0.001, about **$0.0013**, rounded up to **$0.005**.

DynamoDB writes are the largest line because a save rewrites the whole workspace. A smaller workspace costs less; the 32 MB maximum workspace would cost about 30 times more per save. That is the first thing to change at scale (write only changed chunks).

## Gross margin per plan

Stripe fees: 2.9% + $0.30 per card payment plus 0.7% for Stripe Billing subscriptions (Stripe list price, US cards).

**(A) Expected use:** Design partner runs 500 AI builds a month; Team runs 1,000. **At ceiling** means every plan reaches its default AI spend ceiling: $100 for Design partner ($10,000 metered cents) and $200 for Team, which is about $71.43 and $142.86 of real model cost at 1.4× the measured cost. External users and active apps are counted at the plan's included limits.

| Per workspace per month | Design partner, expected | Design partner, at ceiling | Team, expected | Team, at ceiling |
|---|---|---|---|---|
| Price | $500.00 | $500.00 | $1,000.00 | $1,000.00 |
| AI builds | 500 × $0.0126 = $6.30 | $71.43 | 1,000 × $0.0126 = $12.60 | $142.86 |
| Active apps (20 / 50 × $0.05) | $1.00 | $1.00 | $2.50 | $2.50 |
| External users (500 / 2,000 × $0.005) | $2.50 | $2.50 | $10.00 | $10.00 |
| AWS baseline | $1.59 | $1.59 | $1.59 | $1.59 |
| Stripe | $18.30 | $18.30 | $36.30 | $36.30 |
| **Cost to serve** | **$29.69** | **$94.82** | **$62.99** | **$193.25** |
| **Gross margin** | **94.1%** | **81.0%** | **93.7%** | **80.7%** |

Team billed yearly at $12,000 is the same $1,000 a month equivalent, so its margin is the same. Enterprise from $30,000 a year ($2,500 a month equivalent) is usually self-hosted, where the customer's AWS account carries the hosting line: expected 5,000 AI builds ($63.00), Stripe $90.30, cost $153.30, **93.9% margin**; at its $500 AI ceiling, cost $447.44, **82.1% margin**. Pilot costs at most $1.00 of AI at its ceiling plus about $0.80 of AWS for 14 days and up to 10 external users, so about **$1.85 per trial**: treat it as an acquisition cost.

Overage is priced at $25 per extra active app and $2 per extra external user a month against about $0.05 and $0.005 of cost, so every overage dollar is above 99% margin.

## Comparables

Read from search-result pages in December 2026; confirm prices before quoting them to investors.

| Tool | Published price | Source |
|---|---|---|
| Navattic | $6,000 a year for 5 seats (Base) | Prospeo |
| Walnut | $9,000 to $20,000 a year (reported range) | HowdyGo, Costbench |
| Retool | $8 per external user, up to 250 users | Retool |

Untl replaces engineer-weeks per POC, so Team at $12,000 a year is the low end.

## Spend controls

- **Per workspace, monthly:** the owner sets an AI spend ceiling in Studio Settings (default from the plan: $1 Pilot, $100 Design partner, $200 Team, $500 Enterprise). Every host-paid model call reserves its cost against the ceiling in one atomic DynamoDB write before the call starts. At the ceiling, AI builds stop with a plain message; templates, saved skills and published apps keep working.
- **Account wide, daily:** all workspaces together may spend at most `UNTL_BILLING_DAILY_CENTS` (default $50) of host-paid AI per UTC day. This sits in the same transaction, so it cannot be overspent by concurrent builds.
- **Pilot:** AI builds pause 14 days after the first one.
- There is no monthly build or credit quota: plans are metered on active apps and external users only.
- The existing allowances still apply on top: 20 Nexus calls per account per day, 300 per day for the whole hosted service, 5 per demo workspace, and the AI-step caps in [Security and analytics](/docs/security/).

## Break-even

**(A) Fixed cost: $300 a month.** Domain and DNS zones (about $1), landing site on S3 and CloudFront (about $1), CloudWatch alarms (about $5), the public demo's host-paid AI at its daily cap (300 calls × $0.007 × 30 = $63 at most), email and support tools (about $30), and $200 of other tooling. Salaries are not included.

| Fixed cost per month | Design partner workspaces to break even | Team workspaces to break even |
|---|---|---|
| $300 | 300 / ($500 − $29.69) = **1** | 300 / ($1,000 − $62.99) = **1** |
| $5,000 **(A: one part-time engineer)** | 5,000 / $470.31 = **11** | 5,000 / $937.01 = **6** |

## What would change these numbers

- Background build cost is assumed (5 calls). Measure it with `scripts/check-hosted-build.mjs` receipts and replace the $0.035.
- Per active app and per external user costs are assumed. Measure them from CloudWatch `Duration`, DynamoDB consumed capacity and SES sends once a workspace has real traffic.
- Lambda duration per request is assumed. CloudWatch `Duration` for the Studio function gives the real figure.
- Nexus model prices can change. The ceiling meter (`UNTL_BILLING_CALL_CENTS`) should stay above the measured cost per call.

## Turning billing on

Billing is off unless the operator has `UNTL_BILLING=1`. Self-hosted operators and the demo never see it. To run it in Stripe test mode:

1. `UNTL_STRIPE_SECRET_KEY=... node scripts/stripe-seed.mjs` creates the Design partner ($500 a month) and Team ($1,000 a month, $12,000 a year) products and prices (safe to run again), archives the old $29 Team and $199 Scale prices, and prints `UNTL_STRIPE_PRICE_DESIGN`, `UNTL_STRIPE_PRICE_TEAM` and `UNTL_STRIPE_PRICE_TEAM_YEARLY`.
2. Add a Stripe webhook endpoint for `https://<app host>/api/billing/webhook` with `checkout.session.completed`, `customer.subscription.updated` and `customer.subscription.deleted`, and set its signing secret as `UNTL_STRIPE_WEBHOOK_SECRET`.
3. Set on the operator: `UNTL_BILLING=1`, `UNTL_STRIPE_SECRET_KEY`, `UNTL_STRIPE_WEBHOOK_SECRET`, `UNTL_STRIPE_PRICE_DESIGN`, `UNTL_STRIPE_PRICE_TEAM`, `UNTL_STRIPE_PRICE_TEAM_YEARLY`, `UNTL_APP_URL`. Optional: `UNTL_BILLING_DAILY_CENTS`, `UNTL_BILLING_CALL_CENTS`, `UNTL_BILLING_BUILD_UNITS`.

Live keys and live events are refused by the code; only Stripe test mode works today.
