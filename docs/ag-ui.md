# AG-UI endpoint

Untl speaks [AG-UI 1.0](https://docs.ag-ui.com/spec/1.0), the Agent-User
Interaction Protocol, for app builds. Any AG-UI client (CopilotKit, the
`@ag-ui/client` SDK, or a few lines of `fetch`) can start a build, follow its
real steps as events, answer its questions, and read the saved version from
the final event.

Studio uses the same endpoint: its build chat reads the AG-UI stream instead
of polling `GET /api/builds/{id}`.

## Auth

The same session and roles as the builder routes: sign in with
`POST /api/login` (or sign up with `POST /api/signup`) and send the
`untl_session` cookie. A workspace owner or builder may start a run and read
its events. A viewer gets `403`, a signed-out caller gets `401`, and another
workspace asking for a run id it does not own gets `404` (the same answer as
an unknown run). Run ids are 32-byte random tokens; a client's short run id is
replaced with one.

An AG-UI client must sign in first: `/api/agui/run` is not a public endpoint.

## Endpoints

### `POST /api/agui/run`

The body is a `RunAgentInput`:

```json
{
  "threadId": "new",
  "runId": "6f1c2a0e-8f8e-4a2c-9b2d-2b3f8c1c9a11",
  "protocolVersion": "1.0",
  "messages": [{ "id": "m1", "role": "user", "content": "A poll to pick lunch on Friday" }],
  "state": {
    "selection": [{ "id": "<dataset id>", "fields": ["Name", "Date"] }],
    "project": "<project id, when changing an app>",
    "intent": { "who": "...", "job": "...", "audience": "internal", "data": [], "end": "", "questions": [] },
    "plan": { "purpose": "...", "objects": [], "pages": [], "steps": [], "starter": null }
  },
  "resume": [{ "interruptId": "data", "status": "resolved", "payload": { "kind": "data", "via": "skip" } }]
}
```

- `threadId` is the project id for a change to an existing app, or any other
  value (`new`) for a fresh app. A 64-hex project id is treated as the project.
- `messages` is the conversation; the last user message is the request (text
  string, or the text parts of a content-part list).
- `state` carries what the app already knows: the selected map objects
  (`selection`), the project (`project`), the approved plan, the structured
  intent, `fault` (an error from the last run), and `asked` (earlier answers).
  `state.checked: true` says the client already ran the data, intent and key
  cards, so the run starts building without asking again (Studio sets this
  after its own pre-build cards).
- `tools`, `context` and `forwardedProps` are accepted and ignored.
- `resume` answers the interrupts of the run this continues (see below).

On a server that can stream (self-host), with `Accept: text/event-stream` the
answer is `200 text/event-stream`: one AG-UI event per SSE `data:` line,
framed with LF, ending after the terminal event (`RUN_FINISHED` or
`RUN_ERROR`). `: keep-alive` comments may arrive while a build is quiet.

Without `Accept: text/event-stream` (and on hosted, where API Gateway HTTP
APIs do not stream), the answer is JSON:

```json
{
  "runId": "…",
  "threadId": "new",
  "state": "running",
  "cursor": 0,
  "eventsUrl": "/api/agui/runs/<runId>/events"
}
```

A malformed input or a refused sign-in is an HTTP error before any event; a
failure after the run starts is `RUN_ERROR` inside the stream.

### `GET /api/agui/runs/{runId}/events?after=N`

The short-poll cursor endpoint for hosted and for clients that do not stream.
`after` is the number of events already consumed (`next` from the previous
page, `0` to start). The answer is:

```json
{
  "runId": "…",
  "threadId": "new",
  "state": "running",
  "done": false,
  "next": 7,
  "events": [ { "type": "RUN_STARTED", … } ]
}
```

`state` is `running`, `done`, `interrupted`, `failed` or `cancelled`; `done`
is true once the run is closed. `events` is the same list the SSE stream
sends, in the same order. A stranger gets `404`, a viewer `403`, a
signed-out caller `401`. A run stays readable for an hour.

### `POST /api/agui/runs/{runId}/cancel`

Stop a running build (the same as Stop in Studio). Body `{}`. The run closes
with `RUN_FINISHED` and `outcome: { "type": "cancelled" }`.

## Event mapping

Untl's build steps map onto AG-UI events as follows.

| Untl | AG-UI events |
|---|---|
| Run accepted | `RUN_STARTED` (`protocolVersion: "1.0"`), then `STATE_SNAPSHOT` with `threadId`, `project`, `phase`, the resolved `selection` (id, name, field names, row count), `intent` and `plan` |
| Intent step | `STATE_DELTA` `add /intent` with the understood intent summary |
| Plan approved (in `state.plan`) | carried in `STATE_SNAPSHOT.plan` |
| Reasoning summary (`reason` step) | `REASONING_START`, `REASONING_MESSAGE_START` (role `reasoning`), `REASONING_MESSAGE_CONTENT`, `REASONING_MESSAGE_END`, `REASONING_END` |
| Model thinking stage (`think` step) | the same reasoning events, opened while running and closed when the stage ends |
| Read / write file steps | `TOOL_CALL_START` (`read_file` / `write_file`), `TOOL_CALL_ARGS` (`{kind, text, detail?}`), `TOOL_CALL_END`, `TOOL_CALL_RESULT` (`{state, ms, detail?}`) |
| Typecheck and build (`build` step) | tool call `build` with the same events and a result (`state: "ok"` or `"fail"`, time in ms) |
| Design and UX review (`review` step) | tool call `review` with its result |
| Final check (`finish` step) | tool call `finish` with its result |
| Skills, starter, cited passages, fallback | tool calls `load_skills`, `starter`, `cite`, `fallback` |
| Ask card: data, key, access, intent question | `RUN_FINISHED` with `outcome: { "type": "interrupt", "interrupts": [ { id, reason, message, responseSchema, metadata: { tool, args } } ] }` |
| Finished build | `STATE_DELTA` (phase `done`, project, version), one assistant `TEXT_MESSAGE_START/CONTENT/END` with the summary or answer, then `RUN_FINISHED` with `outcome: { "type": "success" }`, `result` (project, version, title, summary, answer, plan, needs, cannot, receipt, steps) and `usage` |
| Failed build | `STATE_DELTA` (phase `failed`), then `RUN_ERROR` with the plain reason |
| Stopped build | open spans and calls closed, `STATE_DELTA` (phase `cancelled`), then `RUN_FINISHED` with `outcome: { "type": "cancelled" }` |

`TOOL_CALL_RESULT.content` is a JSON string, as the protocol asks. `usage`
maps the Nexus receipt: `inputTokens` from `promptTokens`, `outputTokens` from
`completionTokens`, `totalTokens` from `tokens`, with `provider` and `model`.

No system prompt, model key, session token or sample row is ever put in an
event. Step text and detail are the same lines Studio shows.

## Interrupts and resume

Before a build starts, the server may pause to ask (the same cards Studio
shows):

| Interrupt id | `reason` | When | Resume payload |
|---|---|---|---|
| `data` | `ask_data` | A fresh app whose request names data the map does not hold, with no selection | `{ "kind": "data", "via": "skip" }`, or `{ "kind": "data", "via": "sample", "name": "..." }`, or `{ "kind": "data", "via": "list", "name": "...", "datasetId": "...", "fields": [...] }` |
| `intent` | `ask_intent` | A fresh app where the intent step found one essential question | `{ "kind": "intent", "answer": "..." }` or `{ "kind": "intent", "skip": true }`; carry `metadata.intent` back in `state.intent` |
| `key` | `ask_key` | The server has no model (Nexus Auto off) | `{ "kind": "key", "nexus": true }` or `{ "kind": "key", "cancel": true }` |

The interrupt's `metadata.tool` and `metadata.args` are the same arguments
Studio's `ask_data`, `ask_intent`, `ask_key`, `ask_access` and `ask_publish`
cards use, so a client can render a form from `responseSchema` or reuse the
card shapes. The access and publish cards are answered in Studio's publish
panel after a build; a build run itself only raises the three above.

An interrupted run is closed: it ends with `RUN_FINISHED` and an interrupt
outcome. To continue, start a new run (new `runId`, same `threadId`, the same
conversation in `messages`, the same `state`) with `resume` entries answering
every interrupt:

```json
{ "interruptId": "data", "status": "resolved", "payload": { "kind": "data", "via": "skip" } }
```

`status: "cancelled"` abandons an interrupt. A cancelled `key` interrupt ends
the resumed run as cancelled. The server keeps no pause state between runs:
everything the resumed run needs is in its `RunAgentInput`.

## Examples

[`examples/ag-ui-client/`](../examples/ag-ui-client/) is a small
`@ag-ui/client` program that signs in, starts a build, prints the events,
answers an interrupt and prints the saved project and version:

```bash
cd examples/ag-ui-client
npm install
UNTL_URL=http://127.0.0.1:3000 UNTL_EMAIL=you@example.test UNTL_PASSWORD=secret \
  UNTL_ANSWER=skip node index.mjs "A poll to pick lunch on Friday"
```

`HttpAgent` reads the SSE stream, so it talks to a self-host server directly.
On hosted, read the events from the cursor endpoint with `after`.

[`examples/ag-ui-copilotkit/`](../examples/ag-ui-copilotkit/) is a minimal
React page using CopilotKit's AG-UI client (`CopilotKitProvider`,
`CopilotChat`, `useAgent`, `useInterrupt`) with an `HttpAgent` registered
directly, no CopilotKit runtime. It signs in, streams reasoning and tool
steps, answers Untl's interrupt cards and shows the saved version; its
`untlFetch` wrapper falls back to the cursor endpoint on hosted. See its
[README](../examples/ag-ui-copilotkit/README.md).

[`examples/ag-ui-python/`](../examples/ag-ui-python/) is a short terminal
script using the official `ag-ui-protocol` Python SDK for the input and event
models with `httpx` for SSE, and `--cursor` for the hosted cursor endpoint. It
prints the same events, answers interrupts and prints the saved version. See
its [README](../examples/ag-ui-python/README.md).

## Studio

`web/src/editor/agui.ts` is Studio's adapter: it posts the `RunAgentInput`
with `Accept: text/event-stream`, parses SSE (or falls back to the cursor
endpoint when the POST answers with JSON), and turns events into the same
`AgentStep[]`, reasoning parts and final result that Studio's assistant-ui
thread already renders. Stop sends `POST /api/agui/runs/{id}/cancel`.
