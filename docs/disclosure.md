# Buildathon disclosure and release scope

## Buildathon disclosure

The first commit is dated 15 December 2026, inside the build period that began on 14 December. All commits are in this repository.

The landing page, illustrative demo and planning preceded Nexus activation. Development used a custom coding harness calling Fireworks Nexus Auto to generate core implementation drafts including the manifest compiler, provider adapter, workflow editor, operator controls, template codec, custom app generation prompt, projection helpers, Slack pairing, deadline parsing and email skills. Codex and Claude assisted with the runtime, design, source import, guest screens, integration, corrections and verification. In the final stretch, 79 of the 140 merged pull requests were built mainly by Claude Code agents whose model calls all went through Nexus Auto; Codex built pull requests #83 to #89 and Claude built the rest. See [How Untl uses Fireworks Nexus](nexus.md). The live app can also use Nexus Auto for planning. Each use is distinct.

## Third-party work

Untl is built on open source libraries. The main ones are axum, Tokio, rusqlite with SQLite, reqwest, rustls and aws-lc-rs in the Rust operator; React, Papa Parse, Lucide and Vite in the web app; QuickJS through quickjs-emscripten and the AWS SDK in the guest runtime; and Slack Bolt in the optional Slack app. The exact versions are in the lock files. On 17 December every shipped library had a permissive licence, such as MIT, Apache-2.0, BSD, ISC or Unicode-3.0. MPL-2.0 packages are used only as build tools.

Geist and Geist Mono use the [SIL Open Font License](fonts/OFL.txt). The interface uses Lucide icons. The landing page uses marks from GitHub, Linear, Google Sheets and Fireworks AI. All marks belong to their respective owners.

## Release scope

Untl is source-available. The published operator requires a signed license to run. A free evaluation license is in `licensing/evaluation.license` (valid until 18 Jan 2027). For commercial self-hosting terms, open a GitHub issue on wicolian/untl titled "License request". No open-source license is granted for the application. Existing third-party licenses continue to apply.
