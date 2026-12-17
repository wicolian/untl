# Untl

Describe a temporary web app. Attach only the records it needs, try it, launch it with an end time, share one link and save the results.

[Studio](https://app.untl.fyi/) · [24-hour demo](https://demo.untl.fyi/) · [Product site](https://untl.fyi/) · [Guides](docs/guides.md) · [Nexus details](docs/nexus.md) · [Security and limits](docs/security.md) · [Run locally](docs/run-locally.md) · [Agents](docs/agents.md) · [Disclosure](docs/disclosure.md)

![Untl Studio showing a generated app and its Nexus receipt](docs/studio.png)

## Try it in 60 seconds

Open [demo.untl.fyi](https://demo.untl.fyi/) and choose **Start a demo workspace**. No signup; the workspace expires after 24 hours.

1. Under **New app**, choose **Nexus Auto** and type “Build a writing timer with 5, 15 and 25 minute presets and a field to save my goal.” Choose **Generate app**.
2. Watch the real stage and elapsed seconds; **Cancel** keeps the prompt. Read the receipt: `Nexus Auto → deepseek-v4p1-flash-1214-ultrafast · 5,121 tokens · 4.3 s`. **Nexus** screen lists receipts and totals.
3. Choose **Launch**, set an end time, confirm, then **Copy link**.
4. Open the link, save a goal or answer, and see **Saved**.
5. Choose **Close app**, or wait for the deadline. The participant link shows **This app has closed**.
6. Keep the result: **Save results as data**, **Save skill**, **Results report** (print, PDF or CSV), or **Run again**.

Demo data is synthetic. Model calls are real and count against the allowance. At a limit, Studio offers saved skills, templates and Model keys, none needing a Nexus call.

## What Nexus does in each step

By default Nexus Auto picks the model. Receipts show source, picked model, prompt and completion tokens, wall time, Ultra-fast flag and cost when returned. The **Nexus** screen keeps the last 50 receipts per workspace, newest first, with no prompt text or rows, plus totals. **Model keys** brings your own provider key and model. The optional private planning advisor uses operator Claude and OpenAI keys; Nexus Auto combines the result into an editable brief. See [Nexus details](docs/nexus.md).

| Step | What is sent | What the receipt shows |
| --- | --- | --- |
| Generate app, agent draft | Prompt, approved dataset names, field names, counts and relationships. No rows. | Nexus Auto, picked model, tokens, wall time, cost if returned. Kind App. |
| Revise, Translate, Component layout | Current app or layout request, attached data structure, change request. | Same fields. Kind Revision or Component layout. |
| Fix with Nexus | JavaScript error and current source; reply is small exact edits. | Same fields. Kind Repair. |
| Summarize results | Title, field names, up to 200 result rows. | Same fields. Kind Results summary, saved with app. |
| Ask about these results | Question up to 300 characters, up to 200 result rows. | Same fields. Kind Results question, saved with app. |
| Search past results, Ask about these | Query and top matching closed-app rows, up to 200. | Same fields. Kind Search answer; answer names apps used. |

## How it fits together

```mermaid
flowchart LR
  B[Browser: Studio and participant link] --> R[Untl server: Rust router]
  R --> D[(SQLite local or DynamoDB hosted)]
  R --> F[Sandboxed app frame and QuickJS action]
  R --> N[Nexus Auto]
  N --> M[Open-weight models on Fireworks]
  K[SSM: host Nexus key, hosted only] -.-> R
```

## Run it locally

You need stable Rust (edition 2024), a C compiler, Node 22.23 or newer with npm, a checkout that preserves symlinks, and a [signed operator license](licensing/README.md). Set `UNTL_LICENSE_FILE` to its absolute path. From the repository root run

```sh
export UNTL_LICENSE_FILE=/absolute/path/to/your-license
(cd web && npm ci && npm run build)
cargo run --locked
```

Open `http://127.0.0.1:4317`. Each local account owns one workspace. The Rust server serves the React client and stores state in SQLite. It has no default user or bundled credentials. Set `UNTL_FIREWORKS_KEY` for local Nexus Auto; `UNTL_PLAN_LIMIT` defaults to 20 attempts per process. See [Run locally](docs/run-locally.md) for variables and checks, and [Hosted Studio](operator/README.md) for hosting.

## Agents quick start

Agents can reserve stand-ins or draft apps. Drafting is off by default and an agent can never launch. In Studio open **Stand-ins**, choose **Connect an agent**, tick **Let this agent draft apps**, then create a 24-hour token. Keep the token out of prompts, files and version control.

```sh
export UNTL_OPERATOR_URL=http://127.0.0.1:4317
read -rs UNTL_AGENT_TOKEN && export UNTL_AGENT_TOKEN
node agent/untl.mjs draft '{"prompt":"Build a writing timer that saves each finished session."}'
```

Open **New app → Drafted by an agent** to preview, edit and launch the draft. For MCP: `claude mcp add --transport stdio untl -- node "$PWD/agent/untl.mjs" mcp --studio`. Full CLI, stand-ins, inbox, Cursor setup and [packaged skill](agent/skills/untl/SKILL.md): [agent/README.md](agent/README.md), [Agents](docs/agents.md).

## Limits

- **Hosted allowance:** demo workspace: 5 Nexus Auto generations. All hosted workspaces: 150 Nexus Auto calls per UTC day. Signed-up hosted accounts: 20 Nexus Auto calls per UTC day when enabled. The host key stays in SSM, never browser, Terraform state, logs or Git.
- **Local:** `UNTL_PLAN_LIMIT` defaults to 20 generation attempts per process and resets on restart. Not a dollar limit. BYOK keys stay in tab memory.
- **Data:** local state 256 KB; cloud state 64 KB. Preview up to 500 rows and 40 fields; up to 8 datasets per app. Cloud app: up to 20 assignees, 64 KB combined results and reassignment history.
- **Private server:** keep the listener private. Registration lacks email verification, password recovery, organization membership and public abuse controls. Source-available; the published operator needs a signed license. See [Security and limits](docs/security.md) and [Disclosure](docs/disclosure.md).
