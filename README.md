# Untl

Describe a temporary web app. Attach only the records it needs, try it in a preview, then launch it with an end time. Share one link and save the results. Reuse a working app as a skill without generating it again.

[Product site](https://untl.fyi/) · [Guided workflows and sample data](templates/README.md)

## Run privately on Linux

Use a current stable Rust toolchain (edition 2024), a C compiler, Node 22.23 or newer with npm, and a checkout that preserves symlinks. From the repository root run

```sh
(cd web && npm ci && npm run build)
cargo run --locked
```

Open the loopback address on port 4317. Each local account owns one workspace. The Rust server serves the built React client and stores state in SQLite. It has no default user or bundled credentials.

## Three ways to start

- **New app** generates an interactive HTML, CSS and JavaScript document from a prompt using the selected model. Source data is optional. Try “Build a writing timer with 5, 15 and 25 minute presets and a field to save my goal.” Preview edits are temporary. Review the source, give it a deadline, then launch.
- **My skills** stores reusable documents. Campaign studio prepares newsletter drafts, checks subscriber lists and archives campaigns. Customer lifecycle prepares welcome, reply and offboarding drafts. Neither sends email or handles mail delivery. Reopen a skill without an inference call. Revisions or repairs use the selected provider. To move a skill to another workspace, download its JSON and paste it under **Use your own HTML or skill JSON**. Skills carry title and code only. Review code for private text before sharing.
- **Workflows** offers dedicated review, check-in and awards screens with per-person grants, scoring, automatic completion and the versioned untl/v1 manifest. These use a separate list importer and planner. The guided planner supports the host's Nexus key or local template mode. [Try the five-project walkthrough](templates/README.md).

## Connect existing business context

Go to **Connections → Add data**. You can try two linked fictional datasets without credentials. The sample registrations have a team_id that links to teams.id. Choose **New app → Attach data**. Pick the team name and city, pick the registration role, then include both keys. Ask for a lunch checklist with one meal per registration, grouped by team and city. The demo has ten registrations across four teams.

- **Databricks Genie** takes a workspace URL, space ID, a question and a token authorized for that space. It starts a conversation, polls the message and reads one query attachment. Your question is sent to Databricks. Space title and description are offered as context where permitted. The connector imports a snapshot, not the entire Genie space or catalog. [Genie API](https://docs.databricks.com/api/genie/v1/genie-start-conversation)
- **Snowflake** takes the account host, a fully qualified semantic view, comma-separated dimensions and optionally metrics after a vertical bar. For example, use `teams.city | registrations.total_people`. Supply an OAuth token with read permissions and a default warehouse. This submits a bounded [semantic view query](https://docs.snowflake.com/en/sql-reference/constructs/semantic_view) via the [SQL API](https://docs.snowflake.com/en/developer-guide/sql-api/submitting-requests).
- **Google Sheets** reads a [single range](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/get) using a spreadsheet ID, A1 range with column headings, and an OAuth access token with read access.
- **CSV or JSON** accepts a pasted or uploaded table. Choose fields to keep. Set a unique key for datasets you want to reference and describe what the records represent.

External reads use the provider token for the current pull only. The server stores the approved snapshot, field labels, description, key and source reference. There is no scheduled refresh or OAuth consent flow. Remote calls can consume provider resources. Use only data you can share. The preview accepts up to 500 rows and 40 fields per dataset. Select up to eight datasets per custom app. Both ends of a relationship must be selected to include it.

Deleting a source removes its links in the workspace. Previously launched apps have a separate snapshot. No write-back to source systems occurs.

## Models and credentials

**Model keys** lets an operator supply an OpenAI, Anthropic or Fireworks API key and model ID for custom app generation. Untl keeps that key in memory in the open tab until forgotten, signed out or reloaded. Generation passes it through the private server to the selected provider. Use only a trusted installation over HTTPS. Provider billing applies. A local key overrides Nexus for custom apps, so choose Nexus Auto for a Nexus demonstration.

For host-managed Nexus Auto set UNTL_FIREWORKS_KEY in the service environment using a secret store. The server shares a default allowance of 20 generation attempts per process. Set UNTL_PLAN_LIMIT to change it. A restart resets the counter. This is not a dollar limit. Leave the key unset to use skills, custom HTML, local guided templates or BYOK.

Generation sends the prompt, schema, descriptions, counts and eligible relationships to the chosen model. Data rows are excluded. Revision sends the current document, and optional repair uses a bounded set of exact substitutions. Prompts, descriptions and app code can themselves contain sensitive data. Keep secrets out of all three.

## App runtime and boundaries

Generated apps run in a browser frame with an opaque origin, inline scripts and styles, and a restrictive content security policy. The host passes in the selected snapshot and a message channel for state updates. It does not execute generated code server-side. There is no server-side package installation, external tool execution, arbitrary network API or mail transport. Generated code can contain mistakes and can consume browser resources. Inspect what you launch, and use non-sensitive demo data and trusted viewers. This is an early private preview, not a hardened multi-tenant execution environment.

Every viewer of a custom app sees the same approved fields and can edit its shared state. There are no per-row permissions inside custom apps. A guest link grants access by possession within the private installation. Avoid logging links. Closing or expiry revokes reads and writes, but cannot retract copies already seen. Use the dedicated guided review workflow when each reviewer must receive a different subset.

The browser provides `window.untl.data` (rows keyed by dataset name), `untl.links` (approved relationships), `untl.state` (current JSON object), and `await untl.save(next)` (replace the full object, up to 256 KB). Concurrent edits require a reload if the version changed. Closed app owners can export state and save eligible tables of flat records back into Connections. To support reuse, put collections under a top-level name such as `orders`.

UNTL_ADDR can override the loopback listener. UNTL_DB sets the private SQLite file, default .untl/state.sqlite3. UNTL_TAILNET_LOGIN optionally restricts access to an identity supplied by a trusted Tailscale Serve proxy. Do not expose the listener directly. Registration lacks email verification, password recovery, organization membership and public abuse controls. Keep it private.

## Verify

```sh
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
(cd web && npm test && npm run build)
```

## Buildathon disclosure

The landing page, illustrative demo and planning preceded Nexus activation. Development used a custom coding harness calling Fireworks Nexus Auto to generate core implementation drafts including the manifest compiler, provider adapter, workflow editor, operator controls, template codec, custom app generation prompt, projection helpers and email skills. Codex and Claude assisted with the runtime, design, source import, guest screens, integration, corrections and verification. The live app can also use Nexus Auto for planning. Each use is distinct.

Geist and Geist Mono use the [SIL Open Font License](docs/fonts/OFL.txt). The interface uses Lucide icons. The landing page uses marks from GitHub, Linear, Google Sheets and Fireworks AI. All marks belong to their respective owners.

## Release scope

This checkout is a private preview. No open-source license has been selected for the new application yet. Existing third-party licenses continue to apply.
