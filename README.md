# Untl

Run a review, check-in or awards round from a request and a list. When the work finishes or the deadline passes, Untl closes the app and keeps the results in your workspace.

[Product site](https://untl.fyi/) · [Sample data and portable templates](templates/README.md)

## Run privately on Linux

Use a current stable Rust toolchain (edition 2024), a C compiler, Node 22.23 or newer with npm, and a checkout that preserves symlinks. From the repository root run

```sh
(cd web && npm ci && npm run build)
cargo run --locked
```

Open the loopback address on port 4317. Create a local account and choose **Review projects**. The arrow prepares a draft. Review the fields and stopping rule, then launch and open a guest link. To try the full flow, follow the [five-project walkthrough](templates/README.md).

Each account owns one workspace. State persists in SQLite across restarts. The Rust server serves the built React client and runs the deadline sweep. It listens on loopback only. Keep this early version on a trusted host behind private access. There is no hosted identity verification, email recovery, public registration control or organization membership management. A guest link grants access by possession. Share it privately and keep it out of logs. Users must be able to reach the same host. Closing the app revokes future access but cannot erase copies a guest saved.

## Planning

Without an inference key, the app starts in template mode. It recognizes a limited set of English patterns. Portable JSON import works in either mode. With a Fireworks key provisioned by the host in its secret store, enable Nexus Auto by supplying UNTL_FIREWORKS_KEY to the server process. Never put credentials in the checkout or browser bundle.

The planner sends the typed request, item count, local time and weekday to Fireworks. It does not send imported rows. Do not include sensitive information in the prompt. The draft is checked against the selected source before launch. The Rust runtime enforces the final contract and runs only built-in actions. All signed-in operators share the server's inference allowance. UNTL_PLAN_LIMIT sets the maximum planning attempts per server process, default 20 including failed calls. Restarting resets this counter. This is not a billing limit.

UNTL_ADDR can override the loopback socket. UNTL_DB selects the SQLite file, default .untl/state.sqlite3. UNTL_TAILNET_LOGIN optionally restricts the private preview to an identity supplied by a trusted Tailscale Serve proxy. Only enable that option behind a trusted proxy which sets the identity header. Keep the loopback listener private.

## What runs

- Import up to 5,000 CSV or pasted rows. Check the mapped fields and duplicate IDs. Guests receive only the mapped fields for their assigned items.
- Prepare a versioned app manifest. Edit it through a form, a node diagram, blocks or JSON. An owner must launch the app before any guest link works.
- Reviews use balanced round-robin assignments. Operators can replace a reviewer while preserving completed work. Judges score each criterion from 1 to 5. Only fully reviewed projects rank. Ties share a rank, with source order deciding the cutoff for awards.
- Check-in staff share a list. Each item counts once. Awards create an individual printable certificate and acknowledgment link per recipient from a completed ranking.
- Completion, manual closure or expiry retires access. A closed review saves fully scored entries as a reusable source. Incomplete records remain visible to the owner. Export results as CSV.

This release uses logical isolation inside a shared service. It has no arbitrary code execution, external messaging, hosted billing or dedicated compute sandboxes. The marketing examples in docs/ use simulations. They are separate from the working app in web/ and src/.

## Verify

```sh
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
(cd web && npm test && npm run build)
```

## Buildathon disclosure

The landing page, illustrative demo and planning preceded Nexus activation. Development used a custom coding harness calling Fireworks Nexus Auto to generate core implementation drafts including the manifest compiler, provider adapter, workflow editor, operator controls and template codec. Codex and Claude assisted with the runtime, design, source import, guest screens, integration, corrections and verification. The live app can also use Nexus Auto for planning. Each use is distinct.

Geist and Geist Mono use the [SIL Open Font License](docs/fonts/OFL.txt). The interface uses Lucide icons. The landing page uses marks from GitHub, Linear, Google Sheets and Fireworks AI. All marks belong to their respective owners.

## Release scope

This checkout is a private preview. No open-source license has been selected for the new application yet. Existing third-party licenses continue to apply.
