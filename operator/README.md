# Hosted Studio

The public Studio and demo run the same Rust router as a self-hosted operator. The demo creates a separate 24-hour workspace with a random account. It starts empty. The hosted signup uses email and a password. Email ownership, recovery, organization SSO and billing are outside the current preview.

The HTTP API routes guest reads and actions to the guest Lambda. A separate role and Lambda handle workspace requests. Only the configured app and demo domains can reach that handler. The browser uses a host-only Secure, HttpOnly session cookie. The guest runtime has no permission to read operator records.

For each request the handler uses the hash of the session handle to find the account partition, then invokes the signed-license operator in a private temporary directory. Rust checks the account session inside that workspace. The operator reads the entire workspace per request. Concurrent conflicting saves return 409.

Snapshots up to 32 MB raw that fit in nine 340 KB compressed chunks stay in DynamoDB. Larger snapshots up to 128 MB raw go to a private S3 bucket. The same conditional DynamoDB transaction publishes the new revision with its lookups and jobs. A smaller revision can return to chunks. Above 128 MB the operator returns 413 and keeps the prior revision.

Deploy the Terraform bucket, role policy and `UNTL_WORKSPACE_BUCKET` setting with the existing operator archive before deploying the new code. After the first S3 save, keep a blob-aware reader in service. The operator uses the Lambda runtime's S3 client. For local verification install `@aws-sdk/client-s3` alongside the operator bundle and run `node --test "$CHECKOUT/operator/verify-workspaces.cjs"` there with the isolated allowance setup, an empty emulator bucket named by `UNTL_WORKSPACE_BUCKET`, `AWS_ENDPOINT_URL_S3` on the same loopback emulator and the emulator test identity.

Studio registers a cleanup job before each upload and deletes superseded objects after commit. The retirement timer checks the current head at demo expiry or every seven days for accounts. It retries missed deletes and removes unreferenced objects, including those left by deleted accounts. Only the reserved `ws/old/` prefix has automatic seven-day lifecycle expiry. A live account revision can remain unchanged indefinitely.

Demo sessions and records expire after one day. Deletion via TTL can lag. Access is checked independently of physical deletion. Custom guest links grant access to anyone with the link and show the full approved projection. Keep confidential data out of custom public links.

## Package

From a Linux ARM64 build machine with a musl toolchain, stable Rust, Node 22 and Python 3, build the web and guest artifacts and then the operator.

```sh
(cd web && npm ci && npm run build)
(cd runtime && npm ci --ignore-scripts && npm test && npm run package)
cargo build --locked --target aarch64-unknown-linux-musl
python3 operator/package.py
```

The package contains a static executable and the Node handler. It does not include a license, credentials or database. The hosted operator reads an issued license from the string attribute `value` of the `operator-license` record in its private workspace table. Populate this after provisioning from a licensed operator account. Do not put its contents in Terraform variables, logs or Git.

The public endpoint does not expose the Slack bridge. The private bot service restricts requests to a designated user in a designated self-DM. The Rust relay invokes the studio through IAM. For natural language apps the relay asks for metadata, generates the draft through its local model connection and submits the draft after approval. The model key stays on the relay. Saved skills bypass generation.

## Host Nexus key and demo allowance

The hosted operator reads the host Nexus key once per cold start from the SSM SecureString parameter `/untl/nexus-key` and passes it only to the Rust process environment of a Nexus model request that has reserved its allowance slot (guided plan, guide, or Nexus app generation). Other requests, including demo reads and bring-your-own-key generation, never receive the key; they only get a non-secret `UNTL_NEXUS_HOSTED=1` flag so the UI knows Nexus Auto is available. The key is never a Lambda environment variable, Terraform state, log line or workspace record. `infra/operator.tf` grants `ssm:GetParameter` on that parameter. The AWS managed `aws/ssm` key lets SSM decrypt it; if you encrypt the parameter with a customer managed key, grant `kms:Decrypt` for that key too. Create the parameter outside Terraform before deploying this operator. The operator still runs without it: the demo then falls back to saved skills, templates and Model keys.

The 24-hour demo workspace may use the host key with a durable allowance stored in the workspace table:

- at most 5 Nexus Auto generations per demo workspace (50 until 20 Jan 2027 UTC, the buildathon judging window; `UNTL_DEMO_GENERATIONS` overrides);
- at most 300 Nexus Auto calls per UTC day across all hosted workspaces.

The intent and plan steps reserve a generation and return it when the request completes. They still count toward the shared daily ceiling. A judge can plan and build five times if no other action consumes a generation. After the fifth generation, planning also stops.

Each attempt reserves its slot with one conditional DynamoDB transaction before the model call. The counters survive cold starts and concurrent calls cannot overspend them. When many workspaces reserve in the same second and the shared daily counter keeps conflicting, the reservation retries with jittered backoff and then returns 429 `busy` with a plain try-again message; nothing is counted for it. Each hosted Nexus call also claims one of five per-workspace build slots before reserving allowance, so one busy workspace cannot hold every concurrent studio execution and block other workspaces; a sixth concurrent build of the same workspace returns 429 `nexus_limit_workspace_busy` with "This workspace already has 5 builds running. Wait for one to finish, then try again." and nothing is counted for it. A normal session runs one build at a time. A demo workspace has only 5 generations in total, so the cap adds no refusal there: a sixth call started at the same moment would be refused by the 5-generation limit anyway and now gets this plain busy message instead. A signed-up workspace is refused only when it starts a sixth Nexus call while five are still running. A slot expires by itself after 115 seconds if an invocation dies. When a limit is reached, Studio and the planner explain it plainly and offer paths that need no model call: saved skills, templates and Model keys. Self-hosted operators are unchanged: `UNTL_FIREWORKS_KEY` and `UNTL_PLAN_LIMIT` still apply per process.

Signed-up hosted workspaces keep bring-your-own-key behaviour. Set `UNTL_NEXUS_ACCOUNTS=1` in the operator environment (the Terraform studio Lambda environment sets it) to let them use the host key under a small per-account allowance: at most 20 Nexus Auto calls per account per UTC day, counted in the same conditional transaction as the shared daily ceiling under `nexus:account:<scope>:<day>` with a two-day TTL. When that limit is reached the operator returns 429 `nexus_limit_account` with a plain notice and the same no-model paths: saved skills, templates and Model keys. No other environment variable is required.

To verify the allowance against an isolated AWS Emulator stack (the same setup as idle closeout, with `/untl/nexus-key` in SSM and `AWS_ENDPOINT_URL_SSM` pointing at the emulator):

```sh
node --test "$CHECKOUT/operator/verify-allowance.cjs"
```

## App builds in the background

`POST /api/builds` checks the request in the workspace (`--invoke` with `UNTL_BUILD_PREPARE=1`), takes one Nexus allowance unit and one build slot (held for up to 245 seconds), stores the job in two rows that expire after a day (`build:<id>` for progress, `build:<id>:job` for the gzipped request) and invokes the Studio function again with `{"task":"untl.build.v1","id":...}` as an Event. That invocation claims the job with a conditional write, so a repeated event does nothing, runs `untl --build` with the Nexus key in its environment only, copies the steps to the progress row about twice a second, and passes Stop on as SIGTERM. When the builder ends it loads a fresh copy of the workspace, saves the version with `untl --build-save` and retries a lost race. `GET /api/builds/<id>` and `POST /api/builds/<id>/cancel` read only the progress row and need the session that started the build. The function needs `lambda:InvokeFunction` on itself and on `untl-sandbox-v1`, `UNTL_SANDBOX_FUNCTION=untl-sandbox-v1` and a 240-second timeout (`infra/operator.tf`). Without the sandbox the builder makes a one-page app at once.

```sh
UNTL_LICENSE_FILE=... UNTL_FIREWORKS_KEY=... UNTL_OPERATOR_BIN=target/debug/untl node scripts/check-hosted-build.mjs
```

It runs three real builds through the handler against a local AWS Emulator and checks who may read and stop a build, a repeated event, a change that keeps another tab's save, Stop, that no row holds the key and that every slot is given back.

## Builder burst check

`scripts/check-builders.mjs` measures what happens when 1, 5, 10, 20 and 30 people press Generate in the same second, each in their own demo workspace, and then runs a fair-admission check where one crowded signed-up workspace presses Generate 10 times while five demo workspaces each press once. It runs the real hosted operator handler against a throwaway local AWS Emulator and a local fake model server that answers after about 4 seconds. Only the Nexus Generate call is answered by the fake server; every other route uses the built operator binary, so no real model call is made. It prints how many finished, how many got a busy reply, the slowest answer, whether the shared daily counter matches the model calls exactly (no lost or double counts), and that the crowded workspace is capped while the other workspaces still finish. It needs `aws-emulator` on PATH, an operator license file, `runtime/node_modules` and the built operator binary.

```sh
UNTL_LICENSE_FILE=/path/to/operator.license node scripts/check-builders.mjs
```

## Demo smoke test

`scripts/smoke-demo.mjs` runs the judge path against a server through the HTTP API: it starts a demo workspace, generates an app with Nexus Auto, checks the receipt fields, launches the app with an end time, saves one participant answer through the participant link, closes the app and checks that the participant link reports it closed. It prints one line per step with the time taken and exits non-zero on the first failure. It needs Node 22 or newer and no extra packages.

```sh
node scripts/smoke-demo.mjs
node scripts/smoke-demo.mjs http://127.0.0.1:4317
```

The base URL defaults to `https://demo.untl.fyi`. Each run creates a 24-hour demo workspace and uses one Nexus Auto generation, so it counts against the demo allowance. Against the hosted demo the participant calls go to the guest origin returned by the launch response.

## Idle closeout

Access ends at the deadline even when no browser is open. New hosted Studio launches and private Slack approvals write a retirement job in the same transaction as the workspace update. The queue holds only the opaque workspace key, deployment ID and due time. A single EventBridge rule invokes the operator every minute. The scheduler has permission to invoke that function only. There is no public retirement endpoint.

Each invocation reads up to 32 due jobs in deadline order. A job rechecks the app and deadline in its workspace, closes guest access, strips the live snapshot and copies the latest result back into the workspace. A completed job can safely run again. A failed job moves behind new work with a two-minute delay. Concurrent workspace edits use the existing revision check. If the entire demo has expired, the worker closes the guest deployment without restoring the workspace.

Guest requests stop at expiry. Physical cleanup can lag by a schedule interval or longer during a backlog or outage. Check the Studio function logs for `Untl idle closeout` counts. Repeated failures require operator attention before the 30-day recovery window ends. The queue applies to new deployments. Close older unarchived apps from Studio before retiring the old release. Keep the queue when rolling back the function.

### Verify an isolated stack

Use a dedicated AWS Emulator table set, a test operator license and the extracted operator Lambda bundle. Set the emitter and SDK endpoint variables to loopback, `AWS_ACCESS_KEY_ID` to `emulator`, and `UNTL_WORKSPACES` and `UNTL_RETIREMENTS` to the two table names. Run the following from the extracted bundle directory, using the checkout for the test script.

```sh
node --test "$CHECKOUT/operator/verify-idle.cjs"
```

The check uses the packaged Rust executable, SQLite and emulated DynamoDB. A local HTTP substitute accepts only the guest Lambda invocations. It deliberately fails the first close, checks the retry, confirms the final result survives and checks an expired demo stays expired. Verify real permissions and scheduled delivery separately.

## Closed app retention

Workspace owners configure the default under **Apps → Archive settings**. Existing apps have no automatic archive deletion. On launch, the operator records any positive period in the workspace. When a hosted closure has committed the final version, the same transaction queues an archive job with a distinct due key. The worker recomputes the due time from the persisted close time and period. A retry uses the same expected time even when the dispatch time changes. Manual deletion requires the owner, a matching version, explicit confirmation and a closed deployment.

Cleanup clears the closed runtime state first. A failed workspace commit can leave a readable archive for another attempt. Retry from the owner screen after reloading. The original deadline job can still arrive after early removal. A content-free deletion record with app ID, owner ID, deadline and removal time lets that job finish safely. Monitor retirement errors and queue backlog. A local operator checks expired archives while it runs.

## Plan tiers and spend controls (off by default)

Hosted checkout and compute quotas are behind a setting that is off on the hosted site. Leave `UNTL_BILLING` unset and every `/api/billing/*` route returns 404. Set `UNTL_BILLING=1` on the operator to try it. Checkout works in Stripe TEST mode only: set `UNTL_STRIPE_SECRET_KEY` to a test key (`sk_test_...`). Missing keys, live keys (`sk_live_...`), live checkout session IDs and any response with `livemode` not false are refused. No real charge is made. `UNTL_STRIPE_API` can point at a loopback fake for local checks; it defaults to `https://api.stripe.com`.

Plans are metered on **active apps** (published and not ended) and **external users** (distinct signed-in end users in a UTC month), never AI builds or credits. The plans are Pilot (free, 14 days, 1 builder, 3 active POCs, 10 external users, $1 AI spend ceiling), Design partner ($500 a month locked 12 months, 5 builders, 20 active apps, 500 external users, $100 ceiling), Team ($1,000 a month or $12,000 a year, 10 builders, 50 active apps, 2,000 external users, $200 ceiling, $25 per extra active app and $2 per extra external user) and Enterprise (from $30,000 a year, contact only, no checkout, $500 ceiling). The AI spend ceiling is a safety control, not a price, and is shown separately. Each reserved hosted Nexus call adds an estimated `UNTL_BILLING_CALL_CENTS` (default 1 cent) against the month's spend ceiling; there is no monthly call quota. A workspace can lower or raise its own spend limit up to 1,000,000 cents. When a limit is reached the operator returns 429 `billing_limit_spend` or `billing_limit_day` with a plain message and no model call runs.

Routes (signed-in workspace session only): `GET /api/billing` (plan, metered active apps and external users, overage, and the AI spend ceiling), `GET /api/billing/impact?app=<id>` (what publishing this app adds: one active app, the outside users it invites, and the overage cost against the plan), `POST /api/billing/checkout` with `{"plan":"design"}` or `{"plan":"team"}` (add `"interval":"year"` for the yearly Team price), `POST /api/billing/confirm` with `{"sessionId":"cs_test_..."}` after a test checkout completes (the session must be subscription mode, complete and paid for the same workspace), `POST /api/billing/portal`, and `POST /api/billing/limits` with `{"spendLimitCents":20000}`.

Not built yet: subscription renewal and cancellation events, removal of billing records with a closed workspace, and a refusal when a workspace publishes past its plan's active app or external user limits (the impact route shows the overage cost instead). Add these before any paid checkout.

Verify locally against an in-memory store and a loopback fake Stripe server (no key, no network, no charge):

```sh
node --test operator/verify-billing.cjs
```

## Host voice key

Connections (Postgres, internal HTTP APIs, Jira) seal their secrets with a key the operator reads from the SSM SecureString parameter `/untl/connectors-key` (64 hexadecimal characters, for example from `openssl rand -hex 32`) for the routes that read or save connections and for the GitHub webhook task. It is handed only to the Rust process environment as `UNTL_CONNECTORS_KEY`; it is never an environment variable of the hosted Lambda, Terraform state, a log line or a workspace record. `infra/operator.tf` grants `ssm:GetParameter` on that parameter only. Create it outside Terraform before the first connection is saved, and never rotate it without re-saving every connection: saved connections cannot be opened with another key. Without it, saving a connection is refused with a plain message and the hosted service never makes a key of its own, because each request's folder is gone after the request.

Voice input uses ElevenLabs `scribe_v3`. The operator reads its key from the SSM SecureString parameter `/untl/voice-key` when a voice route or an app view needs it. `infra/operator.tf` grants `ssm:GetParameter` on that parameter only. Create it outside Terraform. Without it the microphone is hidden and everything else works. The key is never an environment variable of the hosted Lambda, Terraform state, a log line or a workspace record, and the sound and the text are not stored. Limits per UTC day: 60 clips per demo workspace, 200 per account and 1,000 for the whole site, with at most 10 clips in 10 seconds.

## Billing (Stripe test mode)

Off unless `UNTL_BILLING=1`. Self-hosted operators, the demo and every test run without it. Plans, prices and the cost math are in [docs/unit-economics.md](../docs/unit-economics.md).

- `GET /api/billing` shows the plan, metered active apps and external users this month, any overage, the AI spend ceiling and the Pilot end date. `GET /api/billing/impact?app=<id>` shows what publishing this app adds against the plan: one active app (zero if already active), the outside users its access plan or sign-in email list invites, and the overage cost. The counts come from the workspace snapshot (`custom_apps` rows with `closed IS NULL` and `deadline > now`; `DISTINCT site_users.email` with a sign-in this month; owner plus `members` with the builder role). `POST /api/billing/checkout` opens a Stripe Checkout subscription for `design` (monthly) or `team` (monthly, or `interval: "year"`), using the seeded price when `UNTL_STRIPE_PRICE_<PLAN>` or `UNTL_STRIPE_PRICE_<PLAN>_YEARLY` is set. `POST /api/billing/confirm` applies a completed session to its own workspace. `POST /api/billing/portal` opens the Stripe customer portal. `POST /api/billing/limits` sets the workspace's monthly AI spend ceiling.
- `POST /api/billing/webhook` needs no session. It checks the `Stripe-Signature` HMAC against `UNTL_STRIPE_WEBHOOK_SECRET` (5-minute tolerance) and refuses live events. It handles `checkout.session.completed`, `customer.subscription.updated` (portal plan change, or cancel) and `customer.subscription.deleted` (back to Pilot).
- Before every host-paid model call the operator reserves the call against the workspace's monthly AI spend ceiling and the account-wide daily spend ceiling (`UNTL_BILLING_DAILY_CENTS`, default 5000) in one DynamoDB transaction. A background build spends `UNTL_BILLING_BUILD_UNITS` (default 5) call units. Refusals return 429 with `billing_limit_spend`, `billing_limit_day` or `billing_limit_pilot` and a plain message; templates and saved skills keep working. AI builds are not a plan quota.
- Only Stripe test keys (`sk_test_`, `rk_test_`, `rkcs_test_`) are accepted. `scripts/stripe-seed.mjs` creates the Design partner and Team products and prices (monthly and yearly) idempotently and archives the old $29 Team and $199 Scale prices.
