"""Small I/O boundaries used by shared preparation operations."""

from collections.abc import Mapping
from typing import Any, Protocol
from uuid import UUID

from study_abroad.domain.models import Application, ApplicationDraft


class ApplicationRepository(Protocol):
    def save(self, draft: ApplicationDraft) -> UUID:
        """Return an application ID only after a successful commit."""
        ...

    def get(self, application_id: UUID) -> Application: ...

    def list(self) -> list[Application]: ...


class ProgrammeSource(Protocol):
    def read(self, source_url: str) -> Mapping[str, Any]:
        """Return controlled extraction input, never executable instructions."""
        ...


class PreparationRepository(Protocol):
    @property
    def exists(self) -> bool: ...

    def transaction(self, *, write: bool = True):
        """Yield a serial transaction for tasks, artifacts, bindings and application writes."""
        ...
