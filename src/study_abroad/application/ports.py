"""Small I/O boundaries used by shared preparation operations."""

from __future__ import annotations

from collections.abc import Mapping
from contextlib import AbstractContextManager
from typing import TYPE_CHECKING, Protocol
from uuid import UUID

from study_abroad.domain.json_data import ModelValue
from study_abroad.domain.models import Application, ApplicationDraft

if TYPE_CHECKING:
    from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction
    from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction


class ApplicationReader(Protocol):
    def get(self, application_id: UUID) -> Application: ...


class ApplicationRepository(ApplicationReader, Protocol):
    def save(self, draft: ApplicationDraft) -> UUID:
        """Return an application ID only after a successful commit."""
        ...

    def list(self) -> list[Application]: ...


class ProgrammeSource(Protocol):
    def read(self, source_url: str) -> Mapping[str, ModelValue]:
        """Return controlled extraction input, never executable instructions."""
        ...


class PreparationRepository(Protocol):
    @property
    def exists(self) -> bool: ...

    def transaction(self, *, write: bool = True) -> AbstractContextManager[PreparationTransaction]:
        """Yield a serial transaction for tasks, artifacts, bindings and application writes."""
        ...


class WorkflowRepository(Protocol):
    def transaction(self, *, write: bool = True) -> AbstractContextManager[WorkflowTransaction]: ...
