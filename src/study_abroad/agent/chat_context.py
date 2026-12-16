"""Bound provider context without editing the durable conversation or action authority."""

import json
from dataclasses import dataclass

from langchain_core.messages import AnyMessage, HumanMessage, ToolMessage

# Leave room for the system prompt and current authoritative workspace metadata.
MAX_MESSAGES = 198
MAX_BYTES = 350_000


class ContextOverflow(ValueError):
    """The active turn cannot fit without an explicit recovery decision."""


@dataclass(frozen=True)
class ContextProjection:
    messages: list[AnyMessage]
    omitted_messages: int
    omitted_tool_results: int

    @property
    def notice(self) -> str:
        if not self.omitted_messages and not self.omitted_tool_results:
            return ""
        return (
            f"\nContext window: {self.omitted_messages} older messages and "
            f"{self.omitted_tool_results} oversized tool results are omitted from this view. "
            "The complete conversation remains saved. Do not infer omitted facts, unresolved "
            "questions, preferences, approvals or application selection. Ask the applicant to "
            "restate missing context when needed. Read current preferences, action approvals "
            "and the selected application from their authoritative tools before acting. "
            "An omitted tool result is unavailable evidence; request a narrower read."
        )


def _size(messages: list[AnyMessage]) -> int:
    return sum(len(message.model_dump_json().encode()) for message in messages)


def project_context(
    messages: list[AnyMessage], *, recover_tool_results: bool = False
) -> ContextProjection:
    """Keep a contiguous suffix of complete turns, always including the active turn.

    Human input and tool calls are never shortened. An explicit Continue after a
    context error may replace large tool *results* with an unavailable-evidence
    marker, retaining every call/result identity and leaving checkpoint bytes intact.
    """
    starts = [index for index, message in enumerate(messages) if isinstance(message, HumanMessage)]
    start = starts[-1] if starts else 0
    active = messages[start:]
    omitted_results = 0
    if recover_tool_results:
        active = list(active)
        # Remove the largest result first, retaining recent focused evidence whenever it fits.
        candidates = sorted(
            (index for index, message in enumerate(active) if isinstance(message, ToolMessage)),
            key=lambda index: _size([active[index]]),
            reverse=True,
        )
        for index in candidates:
            if _size(active) <= MAX_BYTES:
                break
            message = active[index]
            replacement = message.model_copy(
                update={
                    "content": json.dumps(
                        {
                            "ok": False,
                            "error": {
                                "code": "context_result_omitted",
                                "message": (
                                    "Result omitted from provider context. Read a narrower "
                                    "scope before relying on it; full output stays saved."
                                ),
                            },
                        }
                    ),
                    "artifact": None,
                    "additional_kwargs": {},
                }
            )
            if _size([replacement]) < _size([message]):
                active[index] = replacement
                omitted_results += 1
    size = _size(active)
    if len(active) > MAX_MESSAGES or size > MAX_BYTES:
        raise ContextOverflow("The active turn exceeds the provider context window.")
    selected = active
    for previous in reversed([index for index in starts if index < start]):
        turn = messages[previous:start]
        turn_size = _size(turn)
        if len(turn) + len(selected) > MAX_MESSAGES or size + turn_size > MAX_BYTES:
            break
        selected = turn + selected
        size += turn_size
        start = previous
    return ContextProjection(selected, start, omitted_results)
