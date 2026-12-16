"""Validate archive storage contracts in staging before publishing restored files."""

import shutil
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

from alembic.util.exc import CommandError
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from study_abroad.application.errors import ApplicationStorageError, WorkflowConflict
from study_abroad.application.funding_comparisons import read_comparisons
from study_abroad.domain.json_data import json_object
from study_abroad.domain.workflow import PreparationRecord
from study_abroad.infrastructure.persistence.applications import SQLiteApplicationRepository
from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
)
from study_abroad.infrastructure.persistence.models import WorkflowRecordRow
from study_abroad.infrastructure.persistence.record_identity import validate_record_identity
from study_abroad.infrastructure.persistence.workflow import SQLiteWorkflowRepository

SCHEMAS: dict[str, dict[str, set[str]]] = {
    "applications.sqlite3": {
        "alembic_version": {"version_num"},
        "applications": {"application_id", "version", "draft_id", "created_at", "updated_at"},
        "application_drafts": {"draft_id", "created_at", "preparation_state"},
        "workflow_records": {"kind", "record_id", "application_id", "payload"},
    },
    "browser-actions.sqlite3": {
        "actions": {"id", "scope", "operation", "fingerprint", "state", "result"}
    },
    "ai-settings.sqlite3": {"defaults": {"id", "route", "version"}},
    "writing.sqlite3": {
        "drafts": {"id", "title", "version", "created_at", "updated_at"},
        "revisions": {"draft_id", "version", "text", "kind", "created_at"},
        "proposals": {"id", "draft_id", "base_version", "text", "status"},
    },
    "assessments.sqlite3": {"assessments": {"id", "kind", "status", "record"}},
    "chats/sessions.sqlite3": {
        "chat_sessions": {"session_id", "route", "policy", "status", "cloud_consent"}
    },
    "chats/terminal-activity.sqlite3": {"events": {"id", "chat", "payload"}},
    "chats/checkpoints.sqlite3": {
        "checkpoints": {"thread_id", "checkpoint_id", "checkpoint"},
        "writes": {"thread_id", "checkpoint_id", "task_id"},
    },
    "preparation-checkpoints.sqlite3": {
        "checkpoints": {"thread_id", "checkpoint_id", "checkpoint"},
        "writes": {"thread_id", "checkpoint_id", "task_id"},
    },
}


def validate_database(path: Path, name: str) -> None:
    """Require a known usable schema; never initialize or modify the archived bytes."""
    with closing(
        sqlite3.connect(path.absolute().as_uri() + "?mode=ro&immutable=1", uri=True)
    ) as db:
        for table, required in SCHEMAS[name].items():
            columns = {row[1] for row in db.execute(f'PRAGMA table_info("{table}")')}
            if not required <= columns:
                raise ValueError(
                    f"Unsupported {name} schema; open and repair the original workspace first."
                )
    if name == "applications.sqlite3":
        _applications(path)
    else:
        from study_abroad.application.workspace_store_validation import validate_store

        validate_store(path, name)


def _applications(path: Path) -> None:
    # Run supported migrations and domain readers against a disposable copy.
    # Validation cannot change the original snapshot or its manifest checksum.
    with tempfile.TemporaryDirectory(prefix="lumio-validate-") as directory:
        copied = Path(directory) / "applications.sqlite3"
        shutil.copyfile(path, copied)
        try:
            initialize_database(copied, require_existing=True)
        except (CommandError, SQLAlchemyError):
            raise ValueError("Stored database revision cannot be opened safely.") from None
        engine = create_sqlite_engine(copied)
        try:
            applications = SQLiteApplicationRepository(engine).list()
            owners = {application.application_id for application in applications}
            with SQLiteWorkflowRepository(engine).transaction(write=False) as tx:
                read_comparisons(tx.session)
                for row in tx.session.scalars(select(WorkflowRecordRow)):
                    payload = json_object(row.payload)
                    if row.application_id is not None and row.application_id not in owners:
                        raise ValueError("Stored record owner is missing.")
                    validate_record_identity(row.kind, row.record_id, payload, row.application_id)
                    if row.kind == "preparation":
                        tx._validated_record(row, PreparationRecord)

        except (ApplicationStorageError, WorkflowConflict, ValidationError):
            raise ValueError("Stored application records cannot be reopened safely.") from None
        finally:
            engine.dispose()
