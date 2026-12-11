"""Trusted host context supplied separately from untrusted operation arguments."""

from collections.abc import Callable
from typing import TypedDict
from uuid import UUID


class OperationContext(TypedDict, total=False):
    action_id: str | None
    caller_scope: str
    selected_application_id: UUID | str | None
    turn_application_id: UUID | str | None
    chat_id: UUID | str | None
    expected_binding_revision: int | None
    permission_check: Callable[[], None] | None
