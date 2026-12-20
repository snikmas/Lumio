"""Validate archive storage contracts in staging before publishing restored files."""

import shutil
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path
from uuid import UUID

from alembic.util.exc import CommandError
from pydantic import BaseModel, TypeAdapter, ValidationError
from sqlalchemy import String, column, inspect, select, table
from sqlalchemy.exc import SQLAlchemyError

from study_abroad.application.deadline_notifications import (
    DISPOSITION_KIND,
    SETTINGS_ID,
    SETTINGS_KIND,
    NotificationDisposition,
    NotificationSettings,
)
from study_abroad.application.errors import (
    ApplicationStorageError,
    RecordNotFound,
    WorkflowConflict,
)
from study_abroad.application.funding_comparisons import read_comparisons
from study_abroad.application.funding_preparation import RECORD_KIND, FundingPreparation
from study_abroad.application.gmail_records import (
    MailAssociation,
    MailAttempt,
    MailConnection,
    MailCorrection,
    MailDraft,
    MailMessage,
    MailPackage,
    MailThread,
    OAuthFeedback,
)
from study_abroad.application.gmail_storage import MailTx, digest
from study_abroad.application.home_journey import LifecycleAction
from study_abroad.application.manual_source_review import KIND, ManualReviewReceipt
from study_abroad.application.portal_pilot_contracts import PortalReceipt
from study_abroad.application.preparation_stages import StageArtifact
from study_abroad.application.preparation_workflows import PreparationArtifact
from study_abroad.application.profile import read_profile
from study_abroad.application.research_jobs import ResearchJobs
from study_abroad.application.saved_preparation import SavedPreparationAction
from study_abroad.application.source_bookmarks import read_bookmarks
from study_abroad.application.support_views import DocumentMutation, InquiryAction
from study_abroad.domain.portal_execution import PortalExecution
from study_abroad.domain.portal_pilot import (
    PortalAction,
    PortalHandoff,
    PortalPackage,
    PortalPreparation,
)
from study_abroad.domain.workflow import (
    Approval,
    BookmarkRemoval,
    Document,
    Opportunity,
    PreparationRecord,
    ReviewPackage,
    Submission,
    TargetResolution,
    UniversityBookmark,
)
from study_abroad.infrastructure.persistence.applications import SQLiteApplicationRepository
from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
)
from study_abroad.infrastructure.persistence.models import (
    PreparationActionRow,
    PreparationArtifactRow,
    PreparationBindingRow,
    PreparationStageRow,
    PreparationWorkflowRow,
    ResearchJobRow,
    SavedPreparationActionRow,
    WorkflowRecordRow,
)
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction
from study_abroad.infrastructure.persistence.workflow import (
    SQLiteWorkflowRepository,
    WorkflowTransaction,
)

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
                _workflow_records(tx, owners)
                _support_records(tx)
                _tasks(
                    PreparationTransaction(
                        tx.session, gmail_gates=tx.gmail_gates, workspace=tx.workspace
                    )
                )
                _mail(MailTx(tx), owners)
        except (ApplicationStorageError, WorkflowConflict, ValidationError):
            raise ValueError("Stored application records cannot be reopened safely.") from None
        finally:
            engine.dispose()


class InvalidRecord(ValueError):
    """Only fixed record labels and validated UUIDs may appear in this error."""


RECORDS: dict[str, type[BaseModel]] = {
    "preparation": PreparationRecord,
    "document": Document,
    "bookmark": Opportunity,
    "bookmark_undo": BookmarkRemoval,
    "university_bookmark": UniversityBookmark,
    "package": ReviewPackage,
    "approval": Approval,
    "submission": Submission,
    "target_resolution": TargetResolution,
    "portal_preparation": PortalPreparation,
    "portal_package": PortalPackage,
    "portal_approval": Approval,
    "portal_handoff": PortalHandoff,
    "portal_action": PortalAction,
    RECORD_KIND: FundingPreparation,
    KIND: ManualReviewReceipt,
    SETTINGS_KIND: NotificationSettings,
    DISPOSITION_KIND: NotificationDisposition,
}


def _workflow_records(tx: WorkflowTransaction, owners: set[UUID]) -> None:
    records = select(WorkflowRecordRow).order_by(WorkflowRecordRow.kind)
    for row in tx.session.scalars(records):
        model = RECORDS.get(row.kind)
        if model is None:
            raise InvalidRecord("unsupported workflow record")
        try:
            if row.application_id is not None and row.application_id not in owners:
                raise ValueError("Stored record owner is missing.")
            record = tx.get(row.kind, row.record_id, model)
            if isinstance(record, PreparationRecord):
                for identifier in record.document_ids:
                    tx.get("document", identifier, Document)
            elif isinstance(record, (BookmarkRemoval, FundingPreparation)):
                if record.snapshot.opportunity_id != row.record_id:
                    raise ValueError("Saved opportunity identity is inconsistent.")
            elif isinstance(record, NotificationSettings) and row.record_id != SETTINGS_ID:
                raise ValueError("Invalid notification settings identity.")
            elif isinstance(record, PortalAction):
                if record.application_id not in owners:
                    raise ValueError("Missing portal application.")
                if record.operation == "synthetic_portal_execution":
                    PortalExecution.model_validate(record.result)
                else:
                    receipt = TypeAdapter(PortalReceipt).validate_python(record.result)
                    if receipt["application_id"] != str(record.application_id):
                        raise ValueError("Portal receipt belongs to another application.")
        except (ValueError, RecordNotFound):
            raise InvalidRecord(f"{row.kind} {row.record_id}") from None


def _support_records(tx: WorkflowTransaction) -> None:
    read_comparisons(tx.session)
    read_bookmarks(tx.session)
    if inspect(tx.session.connection()).has_table("document_action_receipts"):
        receipts = table("document_action_receipts", column("id", String), column("result", String))
        adapter = TypeAdapter(DocumentMutation)
        for identity, result in tx.session.execute(select(receipts.c.id, receipts.c.result)):
            try:
                UUID(identity)
                adapter.validate_json(result)
            except (ValueError, TypeError, AttributeError):
                raise InvalidRecord("document action receipt") from None
    try:
        for link in read_profile(tx).documents:
            tx.get("document", link.document_id, Document)
    except (ValueError, RecordNotFound):
        raise InvalidRecord("applicant profile") from None
    for row in tx.session.scalars(select(SavedPreparationActionRow)):
        try:
            if row.operation == "application_lifecycle":
                progress = LifecycleAction.model_validate(row.payload)
                if (
                    not row.action_key.startswith("application-lifecycle:")
                    or not row.completed
                    or progress.application_id != row.application_id
                    or progress.operation != row.operation
                    or progress.result.get("application_id") != str(row.application_id)
                ):
                    raise ValueError("Saved progress is inconsistent.")
                continue
            saved = SavedPreparationAction.model_validate(row.payload)
            if (
                saved.action_key != row.action_key
                or saved.application_id != row.application_id
                or saved.operation != row.operation
                or (saved.result is not None) != row.completed
            ):
                raise ValueError("Saved request is inconsistent.")
        except ValueError:
            raise InvalidRecord(f"saved application action for {row.application_id}") from None


def _tasks(tx: PreparationTransaction) -> None:
    for flow in tx.session.scalars(select(PreparationWorkflowRow)):
        try:
            workflow = tx.load(flow.chat_id, flow.workflow_id)
            if workflow.artifact_ref is not None:
                tx.artifact(workflow)
            tx.stages(workflow)
        except ValueError:
            raise InvalidRecord(f"application task {flow.workflow_id}") from None
    for binding in tx.session.scalars(select(PreparationBindingRow)):
        try:
            tx.binding(binding.chat_id)
        except ValueError:
            raise InvalidRecord(f"active task for chat {binding.chat_id}") from None
    for action in tx.session.scalars(select(PreparationActionRow)):
        try:
            tx.action(action.chat_id, action.action_id, action.fingerprint)
        except ValueError:
            raise InvalidRecord(f"task action for chat {action.chat_id}") from None
    # Retained revisions may no longer be the active preview or current stage.
    for artifact in tx.session.scalars(select(PreparationArtifactRow)):
        try:
            PreparationArtifact.model_validate(artifact.payload)
        except ValueError:
            raise InvalidRecord(f"saved preview {artifact.artifact_id}") from None
    for stage in tx.session.scalars(select(PreparationStageRow)):
        try:
            StageArtifact.model_validate(stage.payload)
        except ValueError:
            raise InvalidRecord(f"saved step {stage.artifact_id}") from None
    jobs = ResearchJobs(tx.workspace)
    for job in tx.session.scalars(select(ResearchJobRow)):
        try:
            jobs._load(tx, job.job_id, job.chat_id)
        except ValueError:
            raise InvalidRecord(f"research task {job.job_id}") from None


def _mail(tx: MailTx, owners: set[UUID]) -> None:
    # Mail readers resolve application labels even when a restored account is disconnected.
    def require_owner(identifier: str) -> None:
        if UUID(identifier) not in owners:
            raise ValueError("Mail record references a missing application.")

    try:
        connection = tx.record("connection", MailConnection)
        if connection is not None and not connection.get("state"):
            raise ValueError("Missing mail connection state.")
        tx.record("oauth_feedback", OAuthFeedback)
        tx.record("poll_sequence", int)
        drafts: dict[str, MailDraft] = {}
        package = TypeAdapter(MailPackage)
        for key, draft in tx.records("draft:", MailDraft):
            require_owner(draft["application_id"])
            identifier = draft["draft_id"]
            if (
                key != "draft:" + identifier
                or digest(package.validate_python(draft)) != draft["digest"]
            ):
                raise ValueError("Saved inquiry identity or content changed.")
            drafts[identifier] = draft
        for key, attempt in tx.records("attempt:", MailAttempt):
            identifier = attempt["draft_id"]
            original = drafts.get(identifier)
            if (
                key != "attempt:" + identifier
                or original is None
                or original["application_id"] != attempt["application_id"]
                or original["account"] != attempt["account"]
                or original["generation"] != attempt["generation"]
                or original["message_id"] != attempt["message_id"]
                or original["digest"] != attempt["digest"]
            ):
                raise ValueError("Saved delivery does not match its original inquiry.")
        for _, thread in tx.records("thread:", MailThread):
            require_owner(thread["application_id"])
        for _, association in tx.records("association:", MailAssociation):
            require_owner(association["application_id"])
        for _, message in tx.records("message:", MailMessage):
            require_owner(message["application_id"])
        for _, correction in tx.records("correction:", MailCorrection):
            require_owner(correction["old_application_id"])
            require_owner(correction["new_application_id"])
            for previous in correction.get("previous_threads", []):
                require_owner(previous["application_id"])
        for _, inquiry in tx.records("inquiry_action:", InquiryAction):
            receipt = inquiry["result"].get("data")
            if receipt is not None:
                require_owner(receipt["application_id"])
    except ValueError:
        raise InvalidRecord("saved mail record") from None
