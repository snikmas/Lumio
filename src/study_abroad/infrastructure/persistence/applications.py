"""Transactional application persistence using the existing draft mapping."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import Engine, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    DraftConflict,
)
from study_abroad.domain.models import Application, ApplicationDraft
from study_abroad.infrastructure.persistence.mapping import draft_to_row, row_to_draft
from study_abroad.infrastructure.persistence.models import ApplicationDraftRow, ApplicationRow


def _to_application(row: ApplicationRow) -> Application:
    return Application(
        application_id=row.application_id,
        version=row.version,
        created_at=row.created_at,
        updated_at=row.updated_at,
        draft=(
            ApplicationDraft.model_validate(row.current_draft)
            if row.current_draft is not None
            else row_to_draft(row.draft)
        ),
    )


class SQLiteApplicationRepository:
    def __init__(self, engine: Engine) -> None:
        self.engine = engine

    def save(self, draft: ApplicationDraft) -> UUID:
        draft = ApplicationDraft.model_validate(draft.model_dump())
        try:
            with Session(self.engine) as session, session.begin():
                existing = session.scalar(
                    select(ApplicationRow).where(ApplicationRow.draft_id == draft.draft_id)
                )
                if existing is not None:
                    if _to_application(existing).draft != draft:
                        raise DraftConflict("This draft already has different saved content.")
                    application_id = existing.application_id
                else:
                    draft_row = session.get(ApplicationDraftRow, draft.draft_id)
                    if draft_row is not None and row_to_draft(draft_row) != draft:
                        raise DraftConflict("This draft ID already belongs to different content.")
                    if draft_row is None:
                        draft_row = draft_to_row(draft)
                    now = datetime.now(UTC)
                    application = Application(draft=draft, created_at=now, updated_at=now)
                    session.add(
                        ApplicationRow(
                            application_id=application.application_id,
                            version=application.version,
                            created_at=now,
                            updated_at=now,
                            draft=draft_row,
                        )
                    )
                    session.flush()
                    application_id = application.application_id
            # Leaving the transaction context commits. Never return an ID before it succeeds.
            return application_id
        except SQLAlchemyError:
            raise ApplicationStorageError(
                "Application was not saved; database transaction failed."
            ) from None

    def get(self, application_id: UUID) -> Application:
        try:
            with Session(self.engine) as session:
                row = session.get(ApplicationRow, application_id)
                if row is None:
                    raise ApplicationNotFound(f"Application {application_id} was not found.")
                return _to_application(row)
        except SQLAlchemyError:
            raise ApplicationStorageError(
                "Could not load the application from the database."
            ) from None

    def list(self) -> list[Application]:
        try:
            with Session(self.engine) as session:
                rows = session.scalars(
                    select(ApplicationRow).order_by(
                        ApplicationRow.created_at, ApplicationRow.application_id
                    )
                )
                return [_to_application(row) for row in rows]
        except SQLAlchemyError:
            raise ApplicationStorageError(
                "Could not list applications from the database."
            ) from None
