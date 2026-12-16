"""Short serial transactions for typed workflow records and version checks."""

from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from pathlib import Path
from typing import Literal, Protocol, TypeVar
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import Engine, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageBusy,
    ApplicationStorageError,
    RecordNotFound,
    WorkflowConflict,
)
from study_abroad.domain.json_data import JsonObject, json_object, model_json
from study_abroad.domain.models import Application, ApplicationDraft
from study_abroad.domain.workflow import PreparationRecord, utcnow
from study_abroad.infrastructure.gmail_access import GmailAccessBusy, access_gate
from study_abroad.infrastructure.persistence.applications import _to_application
from study_abroad.infrastructure.persistence.database import sqlite_storage_busy
from study_abroad.infrastructure.persistence.mapping import draft_to_row
from study_abroad.infrastructure.persistence.models import (
    ApplicationRow,
    SavedPreparationActionRow,
    WorkflowRecordRow,
)
from study_abroad.infrastructure.persistence.record_identity import validate_record_identity

Record = TypeVar("Record", bound=BaseModel)


class SavedAction(Protocol):
    @property
    def application_id(self) -> UUID: ...

    @property
    def operation(self) -> str: ...

    @property
    def result(self) -> BaseModel | JsonObject | None: ...

    def model_dump(self, *, mode: Literal["json"]) -> JsonObject: ...


class WorkflowTransaction:
    def __init__(self, session: Session, *, gmail_gates: ExitStack, workspace: Path) -> None:
        self.session = session
        self.gmail_gates = gmail_gates
        self.workspace = workspace
        self.gmail_archives: set[UUID] = session.info.setdefault("gmail_archives", set())

    def application(self, application_id: UUID) -> Application:
        row = self.session.get(ApplicationRow, application_id)
        if row is None:
            raise ApplicationNotFound(f"Application {application_id} was not found.")
        return _to_application(row)

    def saved_action(self, key: str, model: type[Record]) -> Record | None:
        row = self.session.get(SavedPreparationActionRow, key)
        return model.model_validate(row.payload) if row else None

    def put_saved_action(self, key: str, action: SavedAction) -> None:
        row = self.session.get(SavedPreparationActionRow, key)
        if row is None:
            row = SavedPreparationActionRow(
                action_key=key, application_id=action.application_id, operation=action.operation
            )
            self.session.add(row)
        row.completed = action.result is not None
        row.payload = json_object(action.model_dump(mode="json"))
        self.session.flush()

    def pending_saved_refresh(self, application_id: UUID) -> bool:
        return (
            self.session.scalar(
                select(SavedPreparationActionRow.action_key)
                .where(
                    SavedPreparationActionRow.application_id == application_id,
                    SavedPreparationActionRow.operation == "refresh_saved_requirements",
                    SavedPreparationActionRow.completed.is_(False),
                )
                .limit(1)
            )
            is not None
        )

    def saved_refresh_actions(self, application_id: UUID, model: type[Record]) -> list[Record]:
        query = select(SavedPreparationActionRow).where(
            SavedPreparationActionRow.application_id == application_id,
            SavedPreparationActionRow.operation == "refresh_saved_requirements",
        )
        return [model.model_validate(row.payload) for row in self.session.scalars(query)]

    def applications(self) -> list[Application]:
        return [_to_application(row) for row in self.session.scalars(select(ApplicationRow))]

    def create_application(self, draft: ApplicationDraft) -> Application:
        """Create an independently owned draft under the existing write reservation."""
        app = Application(draft=draft)
        self.session.add(
            ApplicationRow(
                application_id=app.application_id,
                version=app.version,
                created_at=app.created_at,
                updated_at=app.updated_at,
                draft=draft_to_row(draft),
            )
        )
        self.session.flush()
        return app

    @staticmethod
    def _validated_record(row: WorkflowRecordRow, model: type[Record]) -> Record:
        value = model.model_validate(row.payload)
        WorkflowTransaction._validate_identity(row.kind, row.record_id, value, row.application_id)
        return value

    @staticmethod
    def _validate_identity(
        kind: str, record_id: UUID, value: BaseModel, application_id: UUID | None
    ) -> None:
        validate_record_identity(kind, record_id, model_json(value), application_id)

    def get(self, kind: str, record_id: UUID, model: type[Record]) -> Record:
        row = self.session.get(WorkflowRecordRow, (kind, record_id))
        if row is None:
            raise RecordNotFound(f"{kind} record {record_id} was not found.")
        return self._validated_record(row, model)

    def maybe(self, kind: str, record_id: UUID, model: type[Record]) -> Record | None:
        row = self.session.get(WorkflowRecordRow, (kind, record_id))
        return self._validated_record(row, model) if row else None

    def list(
        self, kind: str, model: type[Record], application_id: UUID | None = None
    ) -> list[Record]:
        query = select(WorkflowRecordRow).where(WorkflowRecordRow.kind == kind)
        if application_id is not None:
            query = query.where(WorkflowRecordRow.application_id == application_id)
        return [self._validated_record(row, model) for row in self.session.scalars(query)]

    def preparations(self) -> dict[UUID, PreparationRecord]:
        return {
            record.application_id: record for record in self.list("preparation", PreparationRecord)
        }

    def _mail_archive(self, record_id: UUID) -> None:
        if (
            self.workspace / ".gmail-installation"
        ).is_file() and record_id not in self.gmail_archives:
            # Never wait on network while holding the SQLite write reservation.
            try:
                self.gmail_gates.enter_context(
                    access_gate(self.workspace, "app-" + str(record_id), exclusive=True)
                )
            except GmailAccessBusy:
                raise WorkflowConflict(
                    "A mail request is finishing. Retry archiving shortly."
                ) from None
            self.gmail_archives.add(record_id)

    def put(
        self, kind: str, record_id: UUID, value: BaseModel, application_id: UUID | None = None
    ) -> None:
        if kind in {"preparation", "portal_preparation"} and application_id != record_id:
            raise WorkflowConflict("Preparation writes require their application owner.")
        self._validate_identity(kind, record_id, value, application_id)
        if kind == "preparation" and isinstance(value, PreparationRecord) and value.archived:
            self._mail_archive(record_id)
        payload = model_json(type(value).model_validate(value.model_dump()))
        if kind == "bookmark":
            self.remove_record("bookmark_undo", record_id)
        row = self.session.get(WorkflowRecordRow, (kind, record_id))
        if row is None:
            self.session.add(
                WorkflowRecordRow(
                    kind=kind, record_id=record_id, application_id=application_id, payload=payload
                )
            )
        else:
            if row.application_id != application_id:
                raise WorkflowConflict("A record cannot change application ownership.")
            row.payload = payload

    def remove_record(self, kind: str, record_id: UUID) -> None:
        row = self.session.get(WorkflowRecordRow, (kind, record_id))
        if row:
            self.session.delete(row)
            self.session.flush()

    def remove_bookmark(self, record_id: UUID) -> None:
        self.remove_record("bookmark_undo", record_id)
        self.remove_record("bookmark", record_id)

    def preparation(self, application_id: UUID) -> PreparationRecord:
        self.application(application_id)
        return self.maybe("preparation", application_id, PreparationRecord) or PreparationRecord(
            application_id=application_id
        )

    def save_preparation(
        self,
        state: PreparationRecord,
        expected_version: int,
        draft: ApplicationDraft | None = None,
    ) -> int:
        row = self.session.get(ApplicationRow, state.application_id)
        if row is None:
            raise ApplicationNotFound("Application was not found.")
        if row.version != expected_version:
            raise WorkflowConflict("The application changed; reload it before editing.")
        if state.archived:
            self._mail_archive(state.application_id)
        row.version += 1
        row.updated_at = utcnow()
        if draft is not None:
            row.current_draft = model_json(draft)
        self.put("preparation", state.application_id, state, state.application_id)
        return row.version


class SQLiteWorkflowRepository:
    def __init__(self, engine: Engine) -> None:
        self.engine = engine

    @contextmanager
    def transaction(self, *, write: bool = True) -> Iterator[WorkflowTransaction]:
        # Acquire the write reservation before reading approval/state, preventing
        # two workers from both claiming the same package or overwriting edits.
        try:
            with ExitStack() as gates:
                with Session(self.engine.execution_options(sqlite_immediate=write)) as session:
                    with session.begin():
                        yield WorkflowTransaction(
                            session,
                            gmail_gates=gates,
                            workspace=Path(self.engine.url.database or "").parent,
                        )
        except SQLAlchemyError as error:
            if sqlite_storage_busy(error):
                raise ApplicationStorageBusy("Application storage is temporarily busy.") from None
            message = (
                "Workflow transaction failed; no success recorded."
                if write
                else "Could not read workflow records."
            )
            raise ApplicationStorageError(message) from None
