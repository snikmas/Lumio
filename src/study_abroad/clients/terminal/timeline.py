"""One monotonic request timeline over the existing local observation stream."""

import time
from collections.abc import Callable
from uuid import uuid4

from pydantic import TypeAdapter

from study_abroad.clients.terminal.contracts import (
    ActivityEvent,
    ChatMessage,
    ChatView,
    EventDisplay,
    UsageSnapshot,
    terminal_messages,
)
from study_abroad.clients.terminal.rendering import (
    show_detail,
    show_event,
    show_message,
    terminal_console,
)
from study_abroad.infrastructure.local_activity import safe_text
from study_abroad.infrastructure.provider_usage import COUNTERS, TurnUsage


class TurnTimeline:
    def __init__(
        self,
        publish: EventDisplay,
        *,
        route: str,
        scope: str = "turn",
        after_message_id: str | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.publish = publish
        self.clock = clock or time.monotonic
        self.started = self.clock()
        self.identifier = str(uuid4())
        self.scope = scope
        self.usage = TurnUsage()
        self.spans: dict[str | None, ActivityEvent] = {}
        self.counted: set[str | None] = set()
        self.models = 0
        self.last_elapsed = 0.0
        self.record(
            {
                "kind": "turn",
                "phase": "start",
                "name": route,
                "scope": scope,
                "after_message_id": after_message_id,
            }
        )

    def record(self, event: ActivityEvent, *, content: str | None = None) -> None:
        elapsed = max(self.last_elapsed, self.clock() - self.started, 0.0)
        self.last_elapsed = elapsed
        event = {**event, "turn": self.identifier, "elapsed": elapsed}
        self.publish(event, content=content)

    def message(self, role: str, message_id: str | None, content: str) -> None:
        if content:
            self.record(
                {"kind": "message", "phase": "finish", "role": role, "message_id": message_id},
                content=content,
            )

    def observe(self, event: ActivityEvent) -> None:
        event = event.copy()
        span = event.get("span")
        if event["kind"] == "model":
            if event["phase"] == "start":
                parent: ActivityEvent = self.spans.get(event.get("parent"), {})
                event["display"] = parent.get("kind") != "model"
                if event["display"]:
                    if event.get("name") == "agent.model":
                        event["status"] = "running" if self.models == 0 else "generating reply"
                        self.models += 1
                    else:
                        event["status"] = "running"
                self.spans[span] = event
            else:
                previous: ActivityEvent = self.spans.get(span, {})
                event["display"] = previous.get("display", True)
                if event.get("leaf") and span not in self.counted:
                    self.counted.add(span)
                    self.usage.add(event.get("usage"))
        elif event["phase"] == "start" and span:
            self.spans[span] = event
        self.record(event)

    def finish(self, status: str, *, pending: bool = False) -> None:
        self.record(
            {
                "kind": "turn",
                "phase": "finish",
                "status": status,
                "scope": self.scope,
                "pending": pending,
                "usage": self.usage.snapshot(),
            }
        )


def usage_lines(usage: dict[str, int] | UsageSnapshot | None) -> tuple[str, str]:
    snapshot = TypeAdapter(UsageSnapshot).validate_python(usage)
    calls = snapshot["calls"]
    labels = ("Input", "Output", "Cached input", "Reasoning")
    values = []
    for key, label in zip(COUNTERS, labels, strict=True):
        covered = snapshot["coverage"][key]
        count = f"{snapshot['totals'][key]:,}" if covered else "not reported"
        if covered and covered < calls:
            count += f" (partial: {covered}/{calls} calls)"
        values.append(f"{label}: {count}")
    return (" · ".join(values[:2]), " · ".join(values[2:]))


def show_timeline_event(event: ActivityEvent, *, content: str | None = None) -> None:
    kind, phase = event["kind"], event["phase"]
    elapsed = event.get("elapsed")  # Legacy activity never receives invented timing.
    if kind == "message":
        if content:
            show_message(event["role"], content, elapsed=elapsed)
    elif kind == "turn":
        if phase == "start":
            console = terminal_console()
            console.print(safe_text(event["name"]), markup=False, highlight=False)
            if event.get("scope") != "turn":
                show_event("request", event["scope"], elapsed=elapsed)
        else:
            status = event["status"]
            if event.get("pending"):
                status = (
                    "pending checkpoint"
                    if status == "pending"
                    else status + " · checkpoint pending"
                )
            label = "turn-status" if event.get("scope") == "turn" else "request-status"
            text = f"{status} · elapsed {elapsed:.1f}s" if elapsed is not None else status
            show_event(label, text, elapsed=elapsed)
            for line in usage_lines(event["usage"]):
                show_detail(line)
    elif kind == "reasoning":
        # This is provider-returned text, not a claim to hidden/full internal thought.
        show_message("reasoning", event.get("text", ""), elapsed=elapsed)
    elif kind == "model":
        if event.get("display") is False:
            return
        # Old provider spans lacked parent IDs. agent.model owns their status.
        if "display" not in event and event.get("name") != "agent.model" and phase != "error":
            return
        if phase == "start":
            status = event.get("status", "running")
            if event.get("name") != "agent.model" and event.get("provider"):
                status += f" · {event['provider']} · {event.get('model', '')}"
            show_event("model-status", status, elapsed=elapsed)
        elif phase == "error":
            text = "failed · " + (event.get("code") or "operation_failed")
            show_event("model-status", text, elapsed=elapsed)
    elif kind == "tool":
        if phase == "start":
            show_event("tool-call", event["name"], elapsed=elapsed)
        else:
            status = "failed" if phase == "error" else "completed"
            parts: list[str] = [event["name"], status]
            if phase == "error":
                parts.append(event.get("code") or "operation_failed")
            if type(event.get("count")) is int:
                parts.append(f"{event['count']} found")
            if "duration" in event:
                parts.append(f"{event['duration']:.1f}s")
            show_event("tool-message", " · ".join(parts), elapsed=elapsed)


def visible_messages(view: ChatView) -> list[ChatMessage]:
    """Match published chat replies; tool decisions remain available in /tools."""
    return [
        message
        for message in terminal_messages(view)
        if message["type"] in {"human", "ai"}
        and message["data"]["content"]
        and not message["data"].get("tool_calls")
    ]


def last_visible_message_id(view: ChatView) -> str | None:
    return next((message["data"].get("id") for message in reversed(visible_messages(view))), None)


def show_history(view: ChatView, events: list[ActivityEvent], display: EventDisplay) -> None:
    """Replay retained groups once; hydrate message references from checkpoints."""
    messages = visible_messages(view)
    positions = {m["data"].get("id"): i for i, m in enumerate(messages) if m["data"].get("id")}
    groups: dict[str, list[ActivityEvent]] = {}
    legacy = []
    for event in events:
        if event.get("turn"):
            groups.setdefault(event["turn"], []).append(event)
        else:
            legacy.append(event)
    shown = set()
    cursor = 0
    for group in groups.values():
        anchors = [positions[e["message_id"]] for e in group if e.get("message_id") in positions]
        # Groups with no retained message references (controls/rejections) still
        # preserve their original order relative to the other retained groups.
        boundary = next(
            (
                positions[e["after_message_id"]] + 1
                for e in group
                if e.get("after_message_id") in positions
            ),
            cursor,
        )
        anchor = min(anchors) if anchors else boundary
        while cursor < anchor:
            if cursor not in shown:
                message = messages[cursor]
                show_message(message["type"], message["data"]["content"])
                shown.add(cursor)
            cursor += 1
        for event in group:
            index = positions.get(event.get("message_id"))
            while index is not None and cursor < index:
                if cursor not in shown:
                    message = messages[cursor]
                    show_message(message["type"], message["data"]["content"])
                    shown.add(cursor)
                cursor += 1
            content = messages[index]["data"]["content"] if index is not None else None
            display(event, content=content)
            if index is not None:
                shown.add(index)
                cursor = max(cursor, index + 1)
    for index, message in enumerate(messages):
        if index not in shown:
            show_message(message["type"], message["data"]["content"])
    for event in legacy:
        display(event)
