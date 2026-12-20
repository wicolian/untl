# Getting started

Untl is the governed runtime for disposable software on company data. It runs as a hosted service, in your own AWS account, or self-hosted on one image. This page shows how to run it on your own machine. To try it with no install, open the [hosted demo](https://demo.untl.fyi/) and follow [the 2-minute tour](/docs/tour/).

## What you need

- Stable Rust (edition 2024) and a C compiler.
- Node 22.23 or newer, with npm.
- A checkout of [wicolian/untl](https://github.com/wicolian/untl) that keeps symlinks.
- A signed license. The repository includes `licensing/evaluation.license`, a free evaluation license for judges, reviewers and anyone trying Untl. It is valid until 18 Jan 2027.

Production use needs a commercial license. To ask for one, open a GitHub issue on wicolian/untl titled "License request".

## Run the server

From the repository root:

```bash
export UNTL_LICENSE_FILE="$PWD/licensing/evaluation.license"
(cd web && npm ci && npm run build)
(cd runtime && npm ci --ignore-scripts)
cargo run --locked
```

The first build takes about 2 minutes. Then open `http://127.0.0.1:4317` and create an account. Each local account owns one workspace. There is no default user and there are no bundled credentials.

Without a license the server stops before it opens its database and prints:

```text
Error: "Set UNTL_LICENSE_FILE to your signed Untl license."
```

## Turn on Nexus Auto

The AI app builder uses Nexus Auto on Fireworks. Set `UNTL_FIREWORKS_KEY` in the service environment, from a secret store. Without it, templates, saved skills, your own HTML and Model keys (bring your own key) still work.

The server shares a default allowance of 20 generation attempts per process. Set `UNTL_PLAN_LIMIT` to change it. A restart resets the counter. It is not a dollar limit.

## Settings

| Variable | Required | Meaning |
| --- | --- | --- |
| `UNTL_LICENSE_FILE` | Yes | Absolute path to a signed license. |
| `UNTL_FIREWORKS_KEY` | No | Turns on Nexus Auto on a local server. |
| `UNTL_PLAN_LIMIT` | No | Nexus generation attempts per process. Default 20. |
| `UNTL_ADDR` | No | Listener address. Default `127.0.0.1:4317`. Must be a loopback address. |
| `UNTL_DB` | No | SQLite state file. Default `.untl/state.sqlite3`. |
| `UNTL_TAILNET_LOGIN` | No | Restricts access to an identity from a trusted Tailscale Serve proxy. |

Keep the listener private. Registration has no email verification, password recovery, organization membership or public abuse controls. See [Security and analytics](/docs/security/).

## Check that it works

On a local server, `GET /api/health` returns `{"ok":true}` with no session. Use it as the health check. The hosted service answers 401 on this route.

```bash
curl -s http://127.0.0.1:4317/api/health
```

## Run the tests

Build the web client and install the runtime first. Some Rust tests run the runtime, and the runtime tests package `web/dist`.

```bash
(cd web && npm ci && npm test && npm run build)
(cd runtime && npm ci --ignore-scripts && npm test)
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
node --test agent/untl.test.mjs
(cd slack && npm ci && npm test)
```

## Back up and restore

Stop the server and copy the `UNTL_DB` file. To restore, put that copy back before you start the server again.

`scripts/check-recovery.mjs` proves recovery on loopback: a fresh install from a clean clone, a signed start, health checks, sign-up, guest read and write, backup and restore, and rollback to the previous build with the same data.

```bash
UNTL_LICENSE_FILE="$PWD/licensing/evaluation.license" node scripts/check-recovery.mjs
```

## Next steps

- Learn the three layers in [Concepts](/docs/concepts/).
- Run the sales engineering POC loop with [The deal loop](/docs/deal-loop/).
- Bring an app from Claude, Lovable, v0 or Codex with [Import and the manifest](/docs/import/).
- Run Untl for a team on your own servers with [Self-host](/docs/self-host/).
- Call the server from your own code with the [API reference](/docs/api-reference/).
