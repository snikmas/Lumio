"""Explicit tool composition; no settings, credentials, or source-mode fallback."""

from contextlib import contextmanager
from pathlib import Path
from uuid import UUID

from alembic.util.exc import CommandError
from sqlalchemy.exc import SQLAlchemyError

from study_abroad.agent.tools import build_tools
from study_abroad.application.errors import ApplicationStorageError
from study_abroad.application.programme_inspection import LiveProgrammeInspectionService
from study_abroad.domain.models import ApplicationDraft
from study_abroad.infrastructure.persistence.applications import SQLiteApplicationRepository
from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
)
from study_abroad.infrastructure.sources.fixtures import FixtureProgrammeSource


class WorkspaceApplications:
    """Open storage only when a tool needs it; reads never initialize a database."""

    def __init__(self, path: Path):
        self.path = path

    @contextmanager
    def _open(self, *, initialize: bool = False):
        try:
            if initialize:
                initialize_database(self.path)
            elif not self.path.is_file():
                raise ApplicationStorageError("No workspace database exists at the selected path.")
            engine = create_sqlite_engine(self.path)
        except (OSError, SQLAlchemyError, CommandError, ValueError):
            raise ApplicationStorageError("Application storage could not be opened.") from None
        try:
            yield SQLiteApplicationRepository(engine)
        finally:
            engine.dispose()

    def save(self, draft: ApplicationDraft) -> UUID:
        with self._open(initialize=True) as repository:
            return repository.save(draft)

    def get(self, application_id: UUID):
        with self._open() as repository:
            return repository.get(application_id)

    def list(self):
        with self._open() as repository:
            return repository.list()


def fixture_tools(*, database: Path, fixtures: Path):
    return build_tools(
        repository=WorkspaceApplications(database),
        source_adapter=FixtureProgrammeSource(fixtures),
    )


def subscription_tools(*, database: Path, cache: Path, source_hosts: list[str]):
    from study_abroad.infrastructure.providers.codex_subscription import CodexSubscriptionClient
    from study_abroad.infrastructure.sources.live_programme import LiveProgrammeResearch
    from study_abroad.infrastructure.sources.public_web import PublicWebFetcher

    hosts = frozenset(host.lower() for host in source_hosts)
    service = LiveProgrammeInspectionService(
        LiveProgrammeResearch(
            fetcher=PublicWebFetcher(allowed_hosts=hosts),
            client=CodexSubscriptionClient(),
        ),
        cache_path=cache,
        cache_namespace="codex-subscription:gpt-6-luna:high:requirements-v1:"
        + ",".join(sorted(hosts)),
    )
    return build_tools(repository=WorkspaceApplications(database), inspection_service=service)
