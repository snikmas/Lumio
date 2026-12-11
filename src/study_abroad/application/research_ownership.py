"""Narrow execution context for explicitly authorized background preparation."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import TYPE_CHECKING
from uuid import UUID

if TYPE_CHECKING:
    from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction


_owner: ContextVar[tuple[UUID, Callable[[PreparationTransaction], None]] | None] = ContextVar(
    "research_job_owner", default=None
)


@contextmanager
def background_owner(
    workflow_id: UUID, check: Callable[[PreparationTransaction], None]
) -> Iterator[None]:
    token = _owner.set((workflow_id, check))
    try:
        yield
    finally:
        _owner.reset(token)


def background_owned(tx: PreparationTransaction, workflow_id: UUID) -> bool:
    owner = _owner.get()
    if owner is None or owner[0] != workflow_id:
        return False
    owner[1](tx)
    return True
