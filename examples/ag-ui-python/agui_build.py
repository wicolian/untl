#!/usr/bin/env python3
"""Drive an Untl build from a terminal over AG-UI 1.0.

    UNTL_URL=http://127.0.0.1:4317 UNTL_EMAIL=you@example.test UNTL_PASSWORD=secret \
        python agui_build.py "A poll to pick lunch on Friday"

Against hosted (app.untl.fyi) API Gateway does not stream, so pass --cursor
and a sign-in cookie from your browser session:

    UNTL_URL=https://app.untl.fyi UNTL_COOKIE="untl_session=..." \
        python agui_build.py --cursor "A poll to pick lunch on Friday"

The script uses the official ag-ui-protocol Python SDK for the RunAgentInput
and event models, and httpx for HTTP and SSE.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import uuid
from typing import Any, Iterator

import httpx
from ag_ui.core import (
    Event,
    ReasoningMessageContentEvent,
    ResumeEntry,
    RunAgentInput,
    RunErrorEvent,
    RunFinishedEvent,
    RunStartedEvent,
    StateDeltaEvent,
    StateSnapshotEvent,
    TextMessageContentEvent,
    ToolCallResultEvent,
    ToolCallStartEvent,
)
from pydantic import TypeAdapter

EVENT = TypeAdapter(Event)
TOOL_NAMES = {"read_file", "write_file", "build", "review", "finish"}


def sign_in(client: httpx.Client, base: str, email: str, password: str) -> None:
    response = client.post(
        "/api/login",
        json={"email": email, "password": password},
        headers={"Origin": base},
    )
    if response.status_code != 200:
        detail = response.json().get("error", response.text[:200]) if response.content else ""
        raise SystemExit(f"sign in failed ({response.status_code}): {detail}")
    if "untl_session" not in client.cookies:
        raise SystemExit("sign in did not return an untl_session cookie")


def stream_events(client: httpx.Client, base: str, body: dict[str, Any]) -> Iterator[Event]:
    """POST with Accept: text/event-stream and yield each AG-UI event."""
    with client.stream(
        "POST",
        "/api/agui/run",
        json=body,
        headers={"Accept": "text/event-stream", "Origin": base},
    ) as response:
        if response.status_code != 200:
            response.read()
            raise SystemExit(f"POST /api/agui/run failed ({response.status_code}): {response.text[:300]}")
        kind = response.headers.get("content-type", "")
        if "text/event-stream" not in kind:
            response.read()
            raise SystemExit(
                f"server answered {kind or 'no content type'} instead of an event stream; "
                "pass --cursor for hosted (GET /api/agui/runs/{id}/events?after=N)"
            )
        for line in response.iter_lines():
            if not line.startswith("data:"):
                continue
            payload = line[len("data:"):].strip()
            if payload:
                yield EVENT.validate_json(payload)


def cursor_events(client: httpx.Client, base: str, body: dict[str, Any]) -> Iterator[Event]:
    """POST without SSE and poll GET /api/agui/runs/{id}/events?after=N."""
    response = client.post(
        "/api/agui/run",
        json=body,
        headers={"Accept": "application/json", "Origin": base},
    )
    if response.status_code != 200:
        detail = response.json().get("error", response.text[:200]) if response.content else ""
        raise SystemExit(f"POST /api/agui/run failed ({response.status_code}): {detail}")
    descriptor = response.json()
    events_url = descriptor["eventsUrl"]
    after = int(descriptor.get("cursor", 0))
    while True:
        page = client.get(f"{events_url}?after={after}", headers={"Origin": base})
        if page.status_code != 200:
            raise SystemExit(f"GET {events_url} failed ({page.status_code}): {page.text[:200]}")
        data = page.json()
        for raw in data.get("events", []):
            yield EVENT.validate_json(json.dumps(raw))
        after = int(data.get("next", after))
        if data.get("done"):
            break
        time.sleep(0.5)


def op_field(op: Any, key: str, default: Any = None) -> Any:
    if isinstance(op, dict):
        return op.get(key, default)
    return getattr(op, key, default)


def print_event(event: Event, thinking: list[bool]) -> None:
    if isinstance(event, RunStartedEvent):
        print(f"run {event.run_id} started on thread {event.thread_id}")
    elif isinstance(event, StateSnapshotEvent):
        snap = event.snapshot or {}
        bits = [str(snap.get(k)) for k in ("phase", "project") if snap.get(k)]
        if bits:
            print(f"state: {' / '.join(bits)}")
    elif isinstance(event, StateDeltaEvent):
        for op in event.delta or []:
            path = op_field(op, "path")
            value = op_field(op, "value")
            if path == "/intent":
                print(f"intent: {json.dumps(value, ensure_ascii=False)}")
            elif path in ("/phase", "/project"):
                print(f"state {path}: {value}")
    elif isinstance(event, ReasoningMessageContentEvent):
        if not thinking[0]:
            sys.stdout.write("[thinking] ")
            thinking[0] = True
        sys.stdout.write(event.delta)
        if event.delta.endswith("\n"):
            thinking[0] = False
    elif isinstance(event, ToolCallStartEvent):
        print(f"\ntool {event.tool_call_name} ({event.tool_call_id})")
    elif isinstance(event, ToolCallResultEvent):
        result = event.content
        try:
            result = json.dumps(json.loads(event.content), ensure_ascii=False)
        except (TypeError, ValueError):
            pass
        print(f"  -> {result}")
    elif isinstance(event, TextMessageContentEvent):
        sys.stdout.write(event.delta)
        if event.delta.endswith("\n"):
            pass
    elif isinstance(event, RunErrorEvent):
        print(f"\nrun error: {event.message}")
    elif isinstance(event, RunFinishedEvent):
        outcome = event.outcome
        kind = getattr(outcome, "type", None) or (outcome or {}).get("type")
        if kind == "success":
            print()
        elif kind == "interrupt":
            for item in getattr(outcome, "interrupts", []) or []:
                message = getattr(item, "message", "") or ""
                print(f"\ninterrupt {item.id} ({item.reason}): {message}")
        elif kind == "cancelled":
            print("\nrun cancelled")


def answer_payload(interrupt: Any, answer: str) -> dict[str, Any]:
    reason = getattr(interrupt, "reason", "")
    if reason == "ask_data":
        if answer.strip() == "sample":
            return {"kind": "data", "via": "sample", "name": "Sample data"}
        return {"kind": "data", "via": "skip"}
    if reason == "ask_intent":
        text = answer.strip()
        if text and text != "skip":
            return {"kind": "intent", "answer": text}
        return {"kind": "intent", "skip": True}
    if reason == "ask_key":
        if answer.strip() == "cancel":
            return {"kind": "key", "cancel": True}
        return {"kind": "key", "nexus": True}
    return {"answer": answer}


def main() -> int:
    parser = argparse.ArgumentParser(description="Drive an Untl build over AG-UI 1.0.")
    parser.add_argument("prompt", nargs="*", help="what to build (default: a poll)")
    parser.add_argument("--url", default=os.environ.get("UNTL_URL", "http://127.0.0.1:4317"))
    parser.add_argument("--email", default=os.environ.get("UNTL_EMAIL", ""))
    parser.add_argument("--password", default=os.environ.get("UNTL_PASSWORD", ""))
    parser.add_argument("--cookie", default=os.environ.get("UNTL_COOKIE", ""),
                        help="existing untl_session cookie (or 'untl_session=...')")
    parser.add_argument("--project", default=os.environ.get("UNTL_PROJECT", "new"),
                        help="project id to change an existing app, or 'new'")
    parser.add_argument("--selection", default=os.environ.get("UNTL_SELECTION", ""),
                        help="JSON list of selected map objects for state.selection")
    parser.add_argument("--answer", default=os.environ.get("UNTL_ANSWER", "skip"),
                        help="answer for interrupts: skip, sample, text, nexus, cancel")
    parser.add_argument("--cursor", action="store_true",
                        help="use the hosted cursor endpoint instead of SSE")
    args = parser.parse_args()

    base = args.url.rstrip("/")
    prompt = " ".join(args.prompt).strip() or "A poll to pick lunch on Friday"
    cookie = args.cookie.strip()
    if cookie and "=" not in cookie:
        cookie = f"untl_session={cookie}"

    with httpx.Client(base_url=base, timeout=httpx.Timeout(600.0, connect=15.0)) as client:
        if cookie:
            client.cookies.set("untl_session", cookie.split("=", 1)[1])
        elif args.email and args.password:
            sign_in(client, base, args.email, args.password)
        else:
            raise SystemExit("Set UNTL_EMAIL and UNTL_PASSWORD, or UNTL_COOKIE, to sign in.")

        state: dict[str, Any] = {"selection": json.loads(args.selection) if args.selection else []}
        messages: list[dict[str, Any]] = [
            {"id": str(uuid.uuid4()), "role": "user", "content": prompt}
        ]
        thread_id = args.project or "new"
        resume: list[dict[str, Any]] | None = None
        result: dict[str, Any] | None = None
        cancelled = False

        while True:
            run_input = RunAgentInput(
                thread_id=thread_id,
                run_id=str(uuid.uuid4()),
                protocol_version="1.0",
                messages=messages,
                state=state,
                resume=[ResumeEntry.model_validate(r) for r in resume] if resume else None,
            )
            body = run_input.model_dump(by_alias=True, exclude_none=True)
            events = cursor_events(client, base, body) if args.cursor else stream_events(client, base, body)

            thinking = [False]
            outcome: Any = None
            failed = False
            for event in events:
                print_event(event, thinking)
                if isinstance(event, StateDeltaEvent):
                    for op in event.delta or []:
                        path = op_field(op, "path")
                        if path in ("/intent", "/project"):
                            state[path.lstrip("/")] = op_field(op, "value")
                if isinstance(event, RunErrorEvent):
                    failed = True
                if isinstance(event, RunFinishedEvent):
                    outcome = event.outcome
                    if getattr(outcome, "type", None) == "success":
                        result = event.result

            if failed:
                return 1
            kind = getattr(outcome, "type", None)
            if kind == "cancelled":
                cancelled = True
                break
            if kind != "interrupt":
                break

            interrupts = getattr(outcome, "interrupts", []) or []
            resume = []
            for interrupt in interrupts:
                answer = args.answer
                if not os.environ.get("UNTL_ANSWER") and sys.stdin.isatty():
                    try:
                        answer = input(f"Answer {interrupt.id} (skip/sample/nexus/cancel/text): ").strip() or "skip"
                    except EOFError:
                        answer = "skip"
                payload = answer_payload(interrupt, answer)
                resume.append(ResumeEntry(interrupt_id=interrupt.id, status="resolved", payload=payload).model_dump(
                    by_alias=True, exclude_none=True
                ))
                intent = (getattr(interrupt, "metadata", None) or {}).get("intent")
                if intent:
                    state["intent"] = intent
                messages.append({"id": str(uuid.uuid4()), "role": "assistant", "content": interrupt.message or interrupt.reason})
                messages.append({"id": str(uuid.uuid4()), "role": "user", "content": json.dumps(payload)})

        if cancelled:
            return 0
        if result:
            project = result.get("project")
            version = (result.get("version") or {}).get("n")
            print(f"\nfinished: project {project}{f' version {version}' if version else ''}")
            if result.get("summary"):
                print(result["summary"])
            if result.get("answer"):
                print(result["answer"])
            print(f'next run: UNTL_PROJECT={project} python agui_build.py "Add a second question"')
            return 0
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
