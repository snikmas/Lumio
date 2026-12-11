"""Narrow the text-only messages used by the preparation chat protocol."""

from collections.abc import Sequence

from langchain_core.messages import BaseMessage, HumanMessage


def message_text(message: BaseMessage) -> str:
    content = message.content
    if not isinstance(content, str):
        raise TypeError("The preparation chat protocol requires text message content.")
    return content


def current_human_message(messages: Sequence[BaseMessage]) -> HumanMessage | None:
    return next(
        (message for message in reversed(messages) if isinstance(message, HumanMessage)), None
    )
