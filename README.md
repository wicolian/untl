# Untl

Untl lets teams describe a temporary web app, attach only needed records, try it, launch with an end time, share one link and save results, for operations, HR and field teams, and participants.

[Studio](https://app.untl.fyi/) · [24-hour demo](https://demo.untl.fyi/) · [Product site](https://untl.fyi/) · [Guides](docs/guides.md) · [Nexus details](docs/nexus.md) · [Security and limits](docs/security.md) · [Run locally](docs/run-locally.md) · [Agents](docs/agents.md) · [Disclosure](docs/disclosure.md)

![Untl Studio showing a generated app and its Nexus receipt](docs/studio.png)

## Try it in 60 seconds

Open [demo.untl.fyi](https://demo.untl.fyi/) and choose **Start a demo workspace**. No signup; it expires after 24 hours.

To see an app with no model call, open any **Ready-made app** on New app, such as **Team poll**. To watch Nexus build:

1. Under **New app**, choose **Nexus Auto** and type “Build a writing timer with 5, 15 and 25 minute presets and a field to save my goal.” Then **Generate app**.
2. Watch the real stage and elapsed seconds; **Cancel** keeps the prompt. The receipt reads `Nexus Auto → deepseek-v4p1-flash-1214-ultrafast · 5,121 tokens · 4.3 s`; **Nexus** lists receipts and totals.
3. Choose **Launch**, set an end time, confirm, then **Copy link**.
4. Open the link, save a goal or answer, and see **Saved**.
5. Choose **Close app**, or wait for the deadline. A new visit to the link shows **This link has closed**.
6. Keep it: **Use as a source**, **Save skill**, **Results report** (at-a-glance counts, plain-name tables, print, PDF or CSV), or **Run again**.

Demo data is synthetic. Model calls are real and count against the allowance; at a limit, saved skills, templates and Model keys work.

## What Nexus does in each step

By default Nexus Auto picks the model. Receipts show source, model, prompt and completion tokens, wall time, Ultra-fast flag and cost when returned. **Nexus** keeps the last 50 receipts per workspace, newest first, no prompt text or rows, with totals. **Model keys** brings your own key and model. Private planning uses operator Claude and OpenAI keys; Nexus Auto combines the result into an editable brief. See [Nexus details](docs/nexus.md).

| Step | What is sent | What the receipt shows |
| --- | --- | --- |
| Generate app, agent draft | Prompt, approved dataset names, fields, counts, relationships. No rows. | Nexus Auto, model, tokens, wall time, cost if returned. Kind App. |
| Revise, Translate, Component layout | App or layout request, attached data structure, change request. | Same fields. Kind Revision or Component layout. |
| Fix with Nexus | Error and current source; reply is small exact edits. | Same fields. Kind Repair. |
| Automatic fix after Generate | Error and generated source once, Nexus builds only. | Same fields. Kind Repair; both receipts shown when the fix succeeds. |
| Summarize results | Title, fields, up to 200 result rows. | Same fields. Kind Results summary, saved with app. |
| Ask about these results | Question up to 300 characters, up to 200 rows. | Same fields. Kind Results question, saved with app. |
| Search past results, Ask about these | Query, optional question and top matching closed-app rows, up to 200. | Same fields. Kind Search answer; names apps used. |

If Nexus returns an app that cannot run, Untl says what was wrong and asks once more, in one use and one summed receipt.

After Generate, the preview checks the new app and fixes one fault once if it fails. When we broke 10 of 10 good apps on purpose, Untl found all 10, fixed 9 and added a median 2.0 s; a good app takes about 0.4 s more. 0 of 50 normal builds needed it.

On 72 runs (24 prompts plus 12 unseen, normal and hosted), the current instructions passed every check 56 times, against 44 before. Median time was 3.8 to 4.9 s; one app cost about $0.007. Method and runs: [docs/eval](docs/eval/README.md).

## How it fits together

```mermaid
flowchart LR
  B[Browser: Studio and link] --> F[Sandboxed app frame]
  B --> H[Operator: Node Lambda hosted or Rust local]
  H --> R[Rust operator]
  H --> D[(DynamoDB hosted)]
  R --> S[(SQLite local)]
  R --> G[Guest runtime Lambda: links and QuickJS]
  R --> N[Nexus Auto]
  N --> M[Fireworks models]
  K[SSM: host key, hosted only] -.-> H
```

## Run it locally

You need stable Rust (edition 2024), a C compiler, Node 22.23 or newer with npm, a symlink-preserving checkout and a [signed operator license](licensing/README.md). Set `UNTL_LICENSE_FILE` to its path and run

```sh
export UNTL_LICENSE_FILE=/absolute/path/to/your-license
(cd web && npm ci && npm run build)
cargo run --locked
```

Open `http://127.0.0.1:4317` and create an account. Each account owns one workspace; the Rust server serves the client and stores SQLite, with no default user or credentials. Set `UNTL_FIREWORKS_KEY` for Nexus; `UNTL_PLAN_LIMIT` defaults to 20 attempts per process. See [Run locally](docs/run-locally.md) and [Hosted Studio](operator/README.md).

## Agents quick start

Agents can reserve stand-ins or draft apps. Drafting is off by default and an agent never launches. In Studio open **Stand-ins → Connect an agent**, tick **Let this agent draft apps**, create a 24-hour token and keep it out of prompts, files and version control.

```sh
export UNTL_OPERATOR_URL=http://127.0.0.1:4317
read -rs UNTL_AGENT_TOKEN && export UNTL_AGENT_TOKEN
node agent/untl.mjs draft '{"prompt":"Build a writing timer that saves each finished session."}'
```

Open **New app → Drafted by an agent** to preview and launch. MCP: `claude mcp add --transport stdio untl -- node "$PWD/agent/untl.mjs" mcp --studio`. CLI, stand-ins, inbox, Cursor and [skill](agent/skills/untl/SKILL.md): [agent/README.md](agent/README.md), [Agents](docs/agents.md).

## Limits

- **Hosted allowance:** 5 Nexus Auto calls per demo workspace, 150 per UTC day across hosted workspaces, 20 per signed-up account per UTC day when enabled. The host key stays in SSM, never browser, Terraform, logs or Git.
- **Local:** `UNTL_PLAN_LIMIT` defaults to 20 attempts per process, resets on restart, not a dollar limit. BYOK keys stay in tab memory.
- **Data:** local state 256 KB; cloud state 64 KB. Preview up to 500 rows, 40 fields and 8 datasets per app. Cloud app: up to 20 assignees, 64 KB results and reassignment history.
- **Private server:** keep the listener private. Registration lacks email verification, password recovery, organization membership and abuse controls. Source-available; the published operator needs a signed license. See [Security](docs/security.md) and [Disclosure](docs/disclosure.md).
