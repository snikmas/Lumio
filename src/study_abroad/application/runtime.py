"""Compose shared local operations without reading provider settings or secrets."""

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Literal

from study_abroad.application.document_registration import recover_registrations
from study_abroad.application.ports import ProgrammeSource
from study_abroad.application.programme_inspection import LiveProgrammeInspectionService
from study_abroad.application.workflow import WorkflowService
from study_abroad.infrastructure.documents import LocalDocumentStore
from study_abroad.infrastructure.persistence.applications import SQLiteApplicationRepository
from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
)
from study_abroad.infrastructure.persistence.workflow import SQLiteWorkflowRepository
from study_abroad.infrastructure.sources.catalogue import FixtureCatalogue
from study_abroad.infrastructure.sources.fixtures import FixtureProgrammeSource
from study_abroad.infrastructure.submissions import FixtureSubmissionAdapter


@contextmanager
def open_workflow(
    workspace: Path,
    fixtures: Path | None = None,
    *,
    fixture_outcome: Literal["success", "rejection", "timeout", "handoff"] = "handoff",
    source_adapter: ProgrammeSource | None = None,
    inspection_service: LiveProgrammeInspectionService | None = None,
) -> Iterator[WorkflowService]:
    if fixtures is None and source_adapter is None and inspection_service is None:
        raise ValueError("Supply explicit fixture sources or a configured inspection service.")
    catalogue = FixtureCatalogue(fixtures) if fixtures is not None else None
    source = source_adapter or (FixtureProgrammeSource(fixtures) if fixtures is not None else None)
    path = workspace / "applications.sqlite3"
    initialize_database(path)
    engine = create_sqlite_engine(path)
    try:
        service = WorkflowService(
            applications=SQLiteApplicationRepository(engine),
            workflow_repository=SQLiteWorkflowRepository(engine),
            catalogue=catalogue,
            source_adapter=source,
            document_store=LocalDocumentStore(workspace),
            submission_adapter=FixtureSubmissionAdapter(fixture_outcome),
            inspection_service=inspection_service,
        )
        recover_registrations(service)
        yield service
    finally:
        engine.dispose()
