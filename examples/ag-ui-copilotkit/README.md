# Untl build in CopilotKit

A minimal React page that uses CopilotKit's AG-UI client to drive an Untl
build. It signs in to Untl, sends a prompt through `CopilotChat`, streams the
build's reasoning and tool steps, answers Untl's pre-build question (data,
intent or model key) with a custom interrupt card, and shows the saved project
and version from the final `RUN_FINISHED` event.

What is in the page:

- `CopilotKitProvider` with `agents__unsafe_dev_only={{ untl: new HttpAgent(...) }}`
  (CopilotKit's documented direct AG-UI connection, no CopilotKit runtime).
- `CopilotChat` for the prompt and the conversation, reasoning and tool calls.
- `useAgent` + `agent.subscribe` for the live phase, thinking text and tool
  step list on the right.
- `useInterrupt` for the Untl ask card (`ask_data`, `ask_intent`, `ask_key`).
  Resolving the card sends the AG-UI `resume` entries that Untl expects.
- `src/untlFetch.ts`: a fetch wrapper for `HttpAgent`. A local Untl server
  answers `POST /api/agui/run` with an SSE stream. Hosted `app.untl.fyi`
  answers JSON (API Gateway HTTP APIs do not stream) with a run id, so the
  wrapper polls `GET /api/agui/runs/{id}/events?after=N` and turns the pages
  into the same SSE stream for `HttpAgent`.

Packages (checked on 20 Dec 2026): `@copilotkit/react-core` 1.84.1,
`@ag-ui/client` 1.0.5, `@ag-ui/core` 1.0.5, React 19.3.1, Vite 8.4.4.
The latest CopilotKit stable, 1.93.1, pins `@a2ui/web_core` 0.15.0, which
requires zod 3 and resolves zod 3.25.76 (GHSA-mrhx-c7xc-m3w5, high) and does
not load under zod 4. 1.84.1 is the latest stable release whose bundled
`@a2ui/web_core` (0.10.4) works with zod 4.6.7. `package.json` overrides
`zod` to 4.6.7 and `@ag-ui/client`/`@ag-ui/core` to 1.0.5. `npm audit` then
reports no high or critical advisories; the 7 remaining are low (`katex`
through CopilotKit's `streamdown`).

## Run against a local Untl server

Start Untl locally as in [docs/run-locally.md](../../docs/run-locally.md)
(default `http://127.0.0.1:4317`). Then:

```bash
cd examples/ag-ui-copilotkit
npm install
UNTL_URL=http://127.0.0.1:4317 npm run dev
```

Open `http://127.0.0.1:5173`, sign in with your local Untl account, and send
a prompt such as `A poll to pick lunch on Friday`. The Vite dev server proxies
`/api` to `UNTL_URL` so the browser stays on one origin.

## Run against app.untl.fyi

Hosted needs a signed-in session. Sign in at `https://app.untl.fyi`, copy the
`untl_session` cookie value from your browser's site storage (the sign-in
token Studio itself uses; you can keep it in your password manager), and pass
it in the environment. Never put it in a file in this repo.

```bash
UNTL_URL=https://app.untl.fyi UNTL_COOKIE="untl_session=<your value>" npm run dev
```

With `UNTL_COOKIE` set, the Vite proxy adds the `Cookie` and `Origin` headers
for `app.untl.fyi` and the page skips the sign-in form. The cursor fallback in
`src/untlFetch.ts` then reads the events from
`GET /api/agui/runs/{id}/events?after=N`. A hosted build uses Nexus Auto and
the workspace allowance.
