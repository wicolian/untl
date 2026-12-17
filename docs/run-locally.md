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

The agent client checks run offline with `node --test agent/untl.test.mjs`. The generator evaluation method and results are in [docs/eval/generator-before.md](eval/generator-before.md); rerun it against a local server with `node scripts/eval-generator.mjs --base http://127.0.0.1:4317 --out docs/eval/generator-before`.
