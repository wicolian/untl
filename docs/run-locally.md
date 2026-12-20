# Run it locally

## Run privately on Linux

The repository includes `licensing/evaluation.license`, a free evaluation license for judges, reviewers and anyone trying Untl, valid until 18 Jan 2027. Production use needs a commercial license; to ask for one, open a GitHub issue on wicolian/untl titled "License request". See [licensing](../licensing/README.md). For the hosted build see [Hosted Studio](../operator/README.md). Use a current stable Rust toolchain (edition 2024), a C compiler, Node 22.23 or newer with npm, and a checkout that preserves symlinks. From the repository root run

```sh
export UNTL_LICENSE_FILE="$PWD/licensing/evaluation.license"
(cd web && npm ci && npm run build)
(cd runtime && npm ci --ignore-scripts)
(cd sandbox && npm ci --ignore-scripts)
(cd sandbox/template && npm ci)
cargo run --locked
```

The first build takes about 2 minutes. Without a license the server stops before it opens its database and prints `Error: "Set UNTL_LICENSE_FILE to your signed Untl license."`

Open the loopback address on port 4317. Each local account owns one workspace. The Rust server serves the built React client and stores state in SQLite. It has no default user or bundled credentials.

Environment variables: `UNTL_ADDR` can override the loopback listener. `UNTL_DB` sets the private SQLite file, default `.untl/state.sqlite3`. `UNTL_TAILNET_LOGIN` optionally restricts access to an identity supplied by a trusted Tailscale Serve proxy. Do not expose the listener directly. Registration lacks email verification, password recovery, organization membership and public abuse controls. Keep it private.

To use Nexus Auto locally, set `UNTL_FIREWORKS_KEY` in the service environment from a secret store. The server shares a default allowance of 20 generation attempts per process. Set `UNTL_PLAN_LIMIT` to change it. A restart resets the counter. This is not a dollar limit. Leave the key unset to use skills, custom HTML, local guided templates or BYOK.

## Verify

Install the runtime dependencies and build the web client first: some Rust tests run the runtime, and the runtime tests package `web/dist`.

```sh
(cd web && npm ci && npm test && npm run build)
(cd runtime && npm ci --ignore-scripts && npm test)
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
node --test agent/untl.test.mjs
(cd slack && npm ci && npm test)
```

Expected on 19 Dec 2026: 51 web tests, 52 runtime tests, 174 Rust tests and 7 agent client tests pass. Without `runtime/node_modules`, the app tables tests in `cargo test` fail. Without `web/dist`, `npm test` in `runtime` stops with "Build web/dist before packaging." The generator evaluation method and results are in [docs/eval](eval/README.md).

## Recovery check

On a local server `GET /api/health` returns `{"ok":true}` with no session, under the same origin and tailnet guards as other `/api` routes. Use it as the local health check. The hosted service answers 401 on this route. Back up the SQLite database by stopping the server and copying the `UNTL_DB` file; restore it by putting that copy back before starting the server again.

`scripts/check-recovery.mjs` proves recovery on loopback only: fresh install from a clean clone, signed start (a tampered license exits before creating the database), health checks, sign-up and guest read and write, a closed guest link staying 410 while the operator is down, database backup and restore, spent allowance on the hosted operator handler against a local AWS Emulator (5 demo calls reserved and counted, sixth returns 429 `nexus_limit_workspace`), and rollback to the previous build with the same data. It needs `aws-emulator` on PATH, a license (the evaluation license works) and the tools listed above.

```sh
UNTL_LICENSE_FILE="$PWD/licensing/evaluation.license" node scripts/check-recovery.mjs
```

Set `UNTL_PREVIOUS_REF` to choose the build to roll back to (default `HEAD~1`) and `CARGO_TARGET_DIR` to reuse one build folder. Measured on this box from a clean clone with warm npm and cargo caches over two runs: web install and build 9.4 to 11.4 s, cargo build 23.0 to 24.6 s, previous build 16.1 to 17.4 s (54.8 to 64.7 s including clone and runtime install), then 7 checks in 11.2 to 13.2 s.
