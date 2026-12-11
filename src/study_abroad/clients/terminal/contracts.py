"""Serialized chat and terminal lifecycle projections consumed by the CLI."""

from collections.abc import Callable
from pathlib import Path
from typing import NotRequired, Protocol, TypedDict, TypeGuard

from study_abroad.agent.contracts import JsonObject
from study_abroad.application.session_views import ChatView as ChatView
from study_abroad.application.session_views import StopView as StopView
from study_abroad.application.sessions import ChatSessions
from study_abroad.infrastructure.local_activity import ActivityEvent as ActivityEvent
from study_abroad.infrastructure.persistence.sessions import SessionSummary as SessionSummary
from study_abroad.infrastructure.provider_usage import UsageSnapshot as UsageSnapshot


class ToolCallData(TypedDict):
    name: str
    args: JsonObject
    id: NotRequired[str | None]
    type: NotRequired[str]


class MessageData(TypedDict, total=False):
    id: str | None
    content: str
    name: str | None
    tool_calls: list[ToolCallData]


class ChatMessage(TypedDict):
    type: str
    data: MessageData


class RuntimePolicy(TypedDict, total=False):
    source_hosts: list[str]
    search_provider: str


class RuntimeFactory(Protocol):
    def __call__(
        self,
        *,
        workspace: Path,
        provider: str,
        fixtures: Path | None,
        source_hosts: list[str] | None,
        search_provider: str,
    ) -> ChatSessions: ...


class EventDisplay(Protocol):
    def __call__(self, event: ActivityEvent, *, content: str | None = None) -> None: ...


type ReadInput = Callable[[str], str]


def _message_entries(value: object) -> TypeGuard[list[ChatMessage]]:
    if not isinstance(value, list):
        return False
    for entry in value:
        if not isinstance(entry, dict) or not isinstance(entry.get("type"), str):
            return False
        data = entry.get("data")
        if not isinstance(data, dict):
            return False
        if "content" in data and not isinstance(data["content"], str):
            return False
        for key in ("id", "name"):
            if key in data and data[key] is not None and not isinstance(data[key], str):
                return False
        calls = data.get("tool_calls", [])
        if not isinstance(calls, list):
            return False
        for call in calls:
            if not isinstance(call, dict) or not isinstance(call.get("name"), str):
                return False
            if not isinstance(call.get("args"), dict):
                return False
            if call.get("id") is not None and not isinstance(call["id"], str):
                return False
            if "type" in call and not isinstance(call["type"], str):
                return False
    return True


def terminal_messages(view: ChatView) -> list[ChatMessage]:
    messages = view["messages"]
    if not _message_entries(messages):
        raise TypeError("Terminal chat messages must use the text preparation protocol.")
    return messages


def complete_chat_view(view: StopView) -> TypeGuard[ChatView]:
    return "messages" in view
