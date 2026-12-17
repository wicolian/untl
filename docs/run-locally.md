# Run it locally

## Run privately on Linux

Install a [signed operator license](../licensing/README.md) before starting the server. For the hosted build see [Hosted Studio](../operator/README.md). Use a current stable Rust toolchain (edition 2024), a C compiler, Node 22.23 or newer with npm, and a checkout that preserves symlinks. Set `UNTL_LICENSE_FILE` to the absolute path of your license file. From the repository root run

```sh
export UNTL_LICENSE_FILE=/absolute/path/to/your-license
(cd web && npm ci && npm run build)
cargo run --locked
```

Open the loopback address on port 4317. Each local account owns one workspace. The Rust server serves the built React client and stores state in SQLite. It has no default user or bundled credentials.

Environment variables: `UNTL_ADDR` can override the loopback listener. `UNTL_DB` sets the private SQLite file, default `.untl/state.sqlite3`. `UNTL_TAILNET_LOGIN` optionally restricts access to an identity supplied by a trusted Tailscale Serve proxy. Do not expose the listener directly. Registration lacks email verification, password recovery, organization membership and public abuse controls. Keep it private.

To use Nexus Auto locally, set `UNTL_FIREWORKS_KEY` in the service environment from a secret store. The server shares a default allowance of 20 generation attempts per process. Set `UNTL_PLAN_LIMIT` to change it. A restart resets the counter. This is not a dollar limit. Leave the key unset to use skills, custom HTML, local guided templates or BYOK.

## Verify

```sh
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
(cd web && npm test && npm run build)
(cd runtime && npm ci --ignore-scripts && npm test)
(cd slack && npm ci && npm test)
```

The agent client checks run offline with `node --test agent/untl.test.mjs`. The generator evaluation method and results are in [docs/eval](eval/README.md).

## Recovery check

`GET /api/health` returns `{"ok":true}` with no session, under the same origin and tailnet guards as other `/api` routes. Use it as the local health check. Back up the SQLite database by stopping the server and copying the `UNTL_DB` file; restore it by putting that copy back before starting the server again.

`scripts/check-recovery.mjs` proves recovery on loopback only: fresh install from a clean clone, signed start (a tampered license exits before creating the database), health checks, sign-up and guest read and write, a closed guest link staying 410 while the operator is down, database backup and restore, spent allowance on the hosted operator handler against a local AWS Emulator (5 demo calls reserved and counted, sixth returns 429 `nexus_limit_workspace`), and rollback to the previous build with the same data. It needs `aws-emulator` on PATH, an operator license and the tools listed above.

```sh
UNTL_LICENSE_FILE=/absolute/path/to/your-license node scripts/check-recovery.mjs
```

Set `UNTL_PREVIOUS_REF` to choose the build to roll back to (default `HEAD~1`) and `CARGO_TARGET_DIR` to reuse one build folder. Measured on this box from a clean clone with warm npm and cargo caches over two runs: web install and build 9.4 to 11.4 s, cargo build 23.0 to 24.6 s, previous build 16.1 to 17.4 s (54.8 to 64.7 s including clone and runtime install), then 7 checks in 11.2 to 13.2 s.
