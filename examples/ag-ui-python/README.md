# Untl build from Python

A short terminal script that drives an Untl build over AG-UI 1.0. It signs in
to Untl, sends a prompt, prints the build's reasoning, tool steps and answer as
events arrive, answers Untl's pre-build question, and prints the saved project
and version.

It uses the official AG-UI Python SDK (`ag-ui-protocol` 1.0.0) for the
`RunAgentInput`, `ResumeEntry` and typed event models, plus `httpx` for HTTP
and SSE. The SDK provides the models and encoder, not a client, so the two
transport functions (`stream_events` and `cursor_events`) are plain `httpx`.

## Install

```bash
cd examples/ag-ui-python
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
```

(With `uv`: `uv venv && uv pip install -r requirements.txt`.)

## Run against a local Untl server

Start Untl locally as in [docs/run-locally.md](../../docs/run-locally.md)
(default `http://127.0.0.1:4317`). Then:

```bash
UNTL_URL=http://127.0.0.1:4317 UNTL_EMAIL=you@example.test UNTL_PASSWORD=secret \
  python agui_build.py "A poll to pick lunch on Friday"
```

The script posts with `Accept: text/event-stream` and reads the SSE stream
that a local server sends.

## Run against app.untl.fyi

Hosted API Gateway does not stream: `POST /api/agui/run` answers with a run id
and the same events are read from `GET /api/agui/runs/{id}/events?after=N`.
Pass `--cursor` for that mode. Hosted needs a signed-in session: sign in at
`https://app.untl.fyi`, copy the `untl_session` cookie value from your
browser's site storage (the sign-in token Studio itself uses; you can keep it
in your password manager), and pass it in the environment. Never commit it.

```bash
UNTL_URL=https://app.untl.fyi UNTL_COOKIE="untl_session=<your value>" \
  python agui_build.py --cursor "A poll to pick lunch on Friday"
```

## Options

| Option | Environment | Meaning |
|---|---|---|
| `--url` | `UNTL_URL` | Untl server, default `http://127.0.0.1:4317` |
| `--email`, `--password` | `UNTL_EMAIL`, `UNTL_PASSWORD` | Sign in with `POST /api/login` |
| `--cookie` | `UNTL_COOKIE` | Existing session cookie (`untl_session=...` or just the value) |
| `--project` | `UNTL_PROJECT` | Project id to change an existing app, or `new` |
| `--selection` | `UNTL_SELECTION` | JSON list of selected map objects for `state.selection` |
| `--answer` | `UNTL_ANSWER` | Answer for interrupts: `skip`, `sample`, text, `nexus` or `cancel` |
| `--cursor` | | Use `GET /api/agui/runs/{id}/events?after=N` instead of SSE |

Without `UNTL_ANSWER`, an interactive terminal asks for the answer to each
interrupt.
