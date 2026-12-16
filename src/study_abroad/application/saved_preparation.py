"""Validated shared access to registered documents and explicit saved refreshes.

An action receipt belongs to one trusted caller scope and one exact request.
Refresh intent commits before external work. A pending receipt is uncertain,
never an instruction to repeat research. Document projections contain no names,
paths, hashes or extracted contents.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING, TypedDict, Unpack

from study_abroad.application.operation_context import OperationContext
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import Application
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application.workflow import WorkflowService

import hashlib
import json
from typing import Literal
from uuid import UUID

from pydantic import Field, TypeAdapter, ValidationError

from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    RecordNotFound,
    WorkflowConflict,
)
from study_abroad.application.preparation_contracts import (
    ContractModel,
    InspectProgrammeRequest,
    PreparationError,
)
from study_abroad.application.preparation_recovery import rule_for, safe_error
from study_abroad.application.preparation_workflows import (
    MAX_RESEARCH_RETRIES,
    PreparationWorkflowError,
    research_scope,
)
from study_abroad.domain.workflow import Document


class ApplicationDocumentsRequest(ContractModel):
    application_id: UUID
    limit: int = Field(default=20, ge=1, le=100, strict=True)
    offset: int = Field(default=0, ge=0, le=10000, strict=True)


class DocumentMetadataRequest(ContractModel):
    application_id: UUID
    document_id: UUID


class SavedRefreshRequest(ContractModel):
    application_id: UUID
    expected_application_version: int = Field(ge=1, strict=True)


class AttachDocumentRequest(SavedRefreshRequest):
    document_id: UUID


class DocumentMetadata(ContractModel):
    application_id: UUID
    application_version: int
    document_id: UUID
    document_version: int
    kind: Literal["transcript", "language_test", "identity", "statement", "cv", "other"]
    mode: Literal["fixture", "local"]
    association: Literal["attached", "unattached"]


class ApplicationDocuments(ContractModel):
    application_id: UUID
    application_version: int
    documents: list[DocumentMetadata]
    total_count: int
    limit: int
    offset: int
    next_offset: int | None


class SavedMutationReceipt(ContractModel):
    application_id: UUID
    application_version: int
    operation: Literal["attach_application_document", "refresh_saved_requirements"]
    document_id: UUID | None = None
    association_only: bool = False
    saved_update: bool = False


class SavedPreparationResult(ContractModel):
    ok: bool
    data: ApplicationDocuments | DocumentMetadata | SavedMutationReceipt | None = None
    error: PreparationError | None = None


class SavedPreparationAction(ContractModel):
    action_key: str
    fingerprint: str
    application_id: UUID
    operation: Literal["attach_application_document", "refresh_saved_requirements"]
    result: SavedPreparationResult | None = None
    cycle_key: str | None = None
    sequence: int = 0
    retry_count: int = 0


type SavedRequest = (
    ApplicationDocumentsRequest
    | DocumentMetadataRequest
    | SavedRefreshRequest
    | AttachDocumentRequest
)

REQUESTS: dict[str, type[SavedRequest]] = {
    "list_application_documents": ApplicationDocumentsRequest,
    "get_document_metadata": DocumentMetadataRequest,
    "attach_application_document": AttachDocumentRequest,
    "refresh_saved_requirements": SavedRefreshRequest,
}
MUTATIONS = {"attach_application_document", "refresh_saved_requirements"}


def safe_arguments(operation: str, arguments: object) -> object:
    """Validate before retaining or tracing model-proposed document arguments."""
    if operation not in REQUESTS:
        return arguments
    try:
        return REQUESTS[operation].model_validate(arguments).model_dump(mode="json")
    except (ValidationError, ValueError, TypeError):
        # The original invalid payload could contain a private filename/path.
        # Keep the call invalid while retaining no private fields or values.
        return {"invalid_arguments": True}


class SavedResultError(TypedDict, total=False):
    code: str
    message: str
    next_action: str | None


def render_result(operation: str, result: JsonObject) -> str:
    if not result.get("ok"):
        error = TypeAdapter(SavedResultError).validate_python(result.get("error", {}))
        text = f"{error.get('code', 'operation_failed')}: {error.get('message', 'Action failed.')}"
        if next_action := error.get("next_action"):
            text += " " + next_action
        return text
    data = SavedPreparationResult.model_validate(result).data
    if data is None:
        raise ValueError("A successful saved-preparation result requires data.")
    heading = f"Application {data.application_id}, version {data.application_version}. "
    if operation == "attach_application_document" and isinstance(data, SavedMutationReceipt):
        return (
            heading + f"Document {data.document_id} is associated. "
            "Association only; suitability and requirement satisfaction are unconfirmed. "
            "This is the committed action receipt; reload status for subsequent changes."
        )
    if operation == "refresh_saved_requirements":
        return (
            heading + "Saved requirements rechecked; the update/audit is stored. "
            "Eligibility, document suitability and readiness remain unconfirmed. "
            "This is the committed action receipt; reload status for subsequent changes."
        )
    documents = data.documents if isinstance(data, ApplicationDocuments) else [data]
    lines = [
        heading
        + (
            f"{data.total_count} associated document(s)."
            if isinstance(data, ApplicationDocuments)
            else "Registered document metadata."
        )
    ]
    lines.extend(
        f"{item.document_id}: {item.kind}, version {item.document_version}, "
        f"{item.association} ({item.mode})."
        for item in documents
        if isinstance(item, DocumentMetadata)
    )
    if isinstance(data, ApplicationDocuments) and data.next_offset is not None:
        lines.append(f"More results at offset {data.next_offset}.")
    return "\n".join(lines)


def failure(code: str) -> SavedPreparationResult:
    messages = {
        "invalid_arguments": "Arguments do not match the saved-preparation request schema.",
        "application_not_found": "The saved application was not found.",
        "document_not_found": "No accessible registered document matches this request.",
        "document_unavailable": "The registered original is missing, altered or unavailable.",
        "application_conflict": "The application changed or is locked; reload before editing.",
        "context_conflict": "Select the exact target application before changing it.",
        "action_conflict": "This action identity already belongs to a different request.",
        "outcome_unknown": (
            "The saved refresh outcome is unresolved. Inspect the application and its "
            "audit before deliberate recovery; research was not repeated."
        ),
        "workflow_recovery_required": (
            "Resolve or recover the existing preparation task using its permitted controls "
            "before starting a saved-record refresh."
        ),
        "action_required": "A trusted stable action identity is required for this mutation.",
        "retry_limit": "Two additional saved-refresh attempts have been used for this cycle.",
        "retry_not_allowed": "Correct the saved-refresh failure before requesting this scope.",
    }
    error = safe_error(code)
    if code in messages:
        error = error.model_copy(update={"message": messages[code]})
        error = error.model_copy(
            update={
                "next_action": {
                    "invalid_arguments": "Use exact IDs, an integer version and declared fields.",
                    "document_not_found": "Check the registered ID and association.",
                    "document_unavailable": "Restore or register the original.",
                    "context_conflict": "Select the target and reload its version.",
                    "application_conflict": "Reload and request the intended action.",
                    "action_conflict": "Reuse an action ID only for its original exact request.",
                    "outcome_unknown": "Inspect the application and audit.",
                    "workflow_recovery_required": "Show the task and its permitted controls.",
                    "action_required": "Use trusted controls with a stable action ID.",
                    "application_not_found": "Select an existing saved application.",
                }.get(code, error.next_action)
            }
        )
    if code in {"retry_limit", "retry_not_allowed"}:
        error = error.model_copy(
            update={
                "next_action": (
                    "After correcting the cause, start a preparation task for this saved "
                    "application and deliberately save its successful preview to begin a new cycle."
                )
            }
        )
    return SavedPreparationResult(ok=False, error=error)


class SavedPreparationAccess:
    def __init__(
        self,
        workflow: WorkflowService,
        *,
        source_mode: str,
        context_transaction: Callable[[WorkflowTransaction], PreparationTransaction] | None = None,
    ) -> None:
        self.workflow = workflow
        self.source_mode = source_mode
        self.context_transaction = context_transaction

    def perform(
        self,
        operation: str,
        arguments: object,
        *,
        action_id: str | None = None,
        caller_scope: str = "direct",
        selected_application_id: UUID | str | None = None,
        chat_id: UUID | str | None = None,
        expected_binding_revision: int | None = None,
        permission_check: Callable[[], None] | None = None,
        turn_application_id: UUID | str | None = None,
    ) -> JsonObject:
        if operation not in REQUESTS or not isinstance(arguments, dict):
            return failure("invalid_arguments").model_dump(mode="json")
        try:
            request = REQUESTS[operation].model_validate(arguments)
        except (ValidationError, ValueError, TypeError):
            return failure("invalid_arguments").model_dump(mode="json")
        try:
            result = self._perform(
                operation,
                request,
                action_id=action_id,
                caller_scope=caller_scope,
                selected_application_id=selected_application_id,
                chat_id=chat_id,
                expected_binding_revision=expected_binding_revision,
                permission_check=permission_check,
            )
        except ApplicationNotFound:
            result = failure("application_not_found")
        except RecordNotFound:
            result = failure("document_not_found")
        except WorkflowConflict:
            result = failure("application_conflict")
        except (ApplicationStorageError, ValidationError, OSError):
            result = failure("application_storage_error")
        except PreparationWorkflowError as error:
            result = failure(error.code)
        except (ValueError, TypeError, KeyError):
            result = failure("invalid_arguments")
        return result.model_dump(mode="json")

    @staticmethod
    def document_metadata(
        tx: WorkflowTransaction,
        app: Application,
        document_id: UUID,
    ) -> DocumentMetadata:
        document = tx.get("document", document_id, Document)
        attached = document_id in tx.preparation(app.application_id).document_ids
        # An exact unassociated ID can be explicitly selected. There is no
        # workspace-wide document enumeration or implicit access via another app.
        if not attached and any(
            document_id in tx.preparation(other.application_id).document_ids
            for other in tx.applications()
            if other.application_id != app.application_id
        ):
            raise RecordNotFound("Document is outside the selected application scope.")
        return DocumentMetadata(
            application_id=app.application_id,
            application_version=app.version,
            document_id=document.document_id,
            document_version=document.version,
            kind=document.kind,
            mode=document.mode,
            association="attached" if attached else "unattached",
        )

    def _context(
        self,
        tx: WorkflowTransaction,
        app: Application,
        operation: str,
        **context_values: Unpack[OperationContext],
    ) -> None:
        selected_application_id = context_values.get("selected_application_id")
        chat_id = context_values.get("chat_id")
        expected_binding_revision = context_values.get("expected_binding_revision")
        if selected_application_id and UUID(str(selected_application_id)) != app.application_id:
            raise PreparationWorkflowError("context_conflict", "Conflicting selection.")
        if chat_id and self.context_transaction:
            context = self.context_transaction(tx)
            _, binding = context.binding(UUID(str(chat_id)))
            if expected_binding_revision is not None and binding != expected_binding_revision:
                raise PreparationWorkflowError("context_conflict", "Task selection changed.")
            if operation == "refresh_saved_requirements":
                scope = research_scope(
                    InspectProgrammeRequest(application_id=app.application_id), app.draft.target
                )
                for task in context.workflows(UUID(str(chat_id)), limit=None):
                    target = (
                        context.application(task.request.application_id).draft.target
                        if task.request.application_id
                        else None
                    )
                    if task.phase != "completed" and research_scope(task.request, target) == scope:
                        raise PreparationWorkflowError(
                            "workflow_recovery_required", "Use task policy."
                        )

    def _perform(
        self,
        operation: str,
        request: SavedRequest,
        **context: Unpack[OperationContext],
    ) -> SavedPreparationResult:
        workflow = self.workflow
        if operation not in MUTATIONS:
            with workflow.records.transaction(write=False) as tx:
                app = tx.application(request.application_id)
                if isinstance(request, DocumentMetadataRequest):
                    return SavedPreparationResult(
                        ok=True, data=self.document_metadata(tx, app, request.document_id)
                    )
                if not isinstance(request, ApplicationDocumentsRequest):
                    raise TypeError("A document listing request is required.")
                ids = sorted(tx.preparation(app.application_id).document_ids, key=str)
                selected = ids[request.offset : request.offset + request.limit]
                end = request.offset + len(selected)
                return SavedPreparationResult(
                    ok=True,
                    data=ApplicationDocuments(
                        application_id=app.application_id,
                        application_version=app.version,
                        documents=[
                            self.document_metadata(tx, app, identifier) for identifier in selected
                        ],
                        total_count=len(ids),
                        limit=request.limit,
                        offset=request.offset,
                        next_offset=end if end < len(ids) else None,
                    ),
                )
        if not isinstance(request, SavedRefreshRequest):
            raise TypeError("A saved mutation request is required.")
        if operation not in {"attach_application_document", "refresh_saved_requirements"}:
            raise ValueError("A saved mutation operation is required.")
        mutation: Literal["attach_application_document", "refresh_saved_requirements"] = (
            "attach_application_document"
            if operation == "attach_application_document"
            else "refresh_saved_requirements"
        )
        action_id = context["action_id"]
        if not isinstance(action_id, str) or not 1 <= len(action_id) <= 128:
            return failure("action_required")
        key = hashlib.sha256(json.dumps([context["caller_scope"], action_id]).encode()).hexdigest()
        fingerprint = hashlib.sha256(
            json.dumps([operation, request.model_dump(mode="json")], sort_keys=True).encode()
        ).hexdigest()
        action = SavedPreparationAction(
            action_key=key,
            fingerprint=fingerprint,
            application_id=request.application_id,
            operation=mutation,
        )
        with workflow.records.transaction() as tx:
            prior = tx.saved_action(key, SavedPreparationAction)
            if prior:
                if prior.fingerprint != fingerprint:
                    return failure("action_conflict")
                return prior.result or failure("outcome_unknown")
            app, _ = workflow._editable(
                tx, request.application_id, request.expected_application_version
            )
            self._context(tx, app, operation, **context)
            if isinstance(request, AttachDocumentRequest):
                self.document_metadata(tx, app, request.document_id)
                try:
                    workflow._attach_document(
                        tx,
                        app.application_id,
                        request.document_id,
                        request.expected_application_version,
                    )
                except (OSError, ValueError) as error:
                    if isinstance(error, WorkflowConflict):
                        raise
                    return failure("document_unavailable")
                result = SavedPreparationResult(
                    ok=True,
                    data=SavedMutationReceipt(
                        application_id=app.application_id,
                        application_version=tx.application(app.application_id).version,
                        operation=mutation,
                        document_id=request.document_id,
                        association_only=True,
                    ),
                )
                tx.put_saved_action(key, action.model_copy(update={"result": result}))
                return result
            if {str(item.mode) for item in app.draft.evidence} != {self.source_mode}:
                return failure("source_mode_conflict")
            permission_check = context.get("permission_check")
            if permission_check:
                permission_check()
            if tx.pending_saved_refresh(app.application_id):
                return failure("outcome_unknown")
            # A successful saved recheck starts a new future cycle. Failed
            # cycles reuse B4's two-retry allowance, scoped to this caller,
            # application, source policy and exact research scope, not globally.
            policy = getattr(workflow.inspection_service, "cache_namespace", self.source_mode)
            completed_tasks = []
            if context["chat_id"] and self.context_transaction:
                task_tx = self.context_transaction(tx)
                completed_tasks = sorted(
                    str(task.workflow_id)
                    for task in task_tx.workflows(UUID(str(context["chat_id"])), limit=None)
                    if task.phase == "completed"
                    and task.result_application_id == app.application_id
                )
            cycle = hashlib.sha256(
                json.dumps(
                    [
                        context["caller_scope"],
                        str(app.application_id),
                        self.source_mode,
                        policy,
                        completed_tasks,
                        research_scope(
                            InspectProgrammeRequest(application_id=app.application_id),
                            app.draft.target,
                        ),
                    ]
                ).encode()
            ).hexdigest()
            previous = tx.saved_refresh_actions(app.application_id, SavedPreparationAction)
            matching = [item for item in previous if item.cycle_key == cycle]
            latest = max(matching, key=lambda item: item.sequence) if matching else None
            retries = 0
            if latest and latest.result and not latest.result.ok:
                if latest.result.error is None:
                    return failure("outcome_unknown")
                code = latest.result.error.code
                rejected = {
                    "application_conflict",
                    "context_conflict",
                    "session_stopped",
                    "cloud_consent_required",
                    "workflow_recovery_required",
                }
                if code not in rejected:
                    rule = rule_for(code)
                    if not (rule.retry or rule.refresh):
                        return failure("retry_not_allowed")
                if latest.retry_count >= MAX_RESEARCH_RETRIES:
                    return failure("retry_limit")
                retries = latest.retry_count + 1
            action = action.model_copy(
                update={
                    "cycle_key": cycle,
                    "sequence": max((item.sequence for item in previous), default=0) + 1,
                    "retry_count": retries,
                }
            )
            tx.put_saved_action(key, action)

        # Only the intent is committed here. No transaction spans network calls.
        def complete(tx: WorkflowTransaction, code: str | None = None) -> None:
            current = tx.application(app.application_id)
            self._context(tx, current, operation, **context)
            if context["permission_check"]:
                context["permission_check"]()
            result = failure(code) if code else SavedPreparationResult(ok=True)
            result.data = SavedMutationReceipt(
                application_id=current.application_id,
                application_version=current.version,
                operation=mutation,
                saved_update=code is None,
            )
            tx.put_saved_action(key, action.model_copy(update={"result": result}))

        try:
            workflow._refresh_requirements(
                app, action_callback=complete, research_guard=context["permission_check"]
            )
        except Exception as error:
            # Business/audit commit and receipt are atomic. An uncommitted or
            # uncertain outcome stays pending and cannot trigger another dispatch.
            with workflow.records.transaction(write=False) as tx:
                saved = tx.saved_action(key, SavedPreparationAction)
            if saved and saved.result:
                return saved.result
            # These rejections prove that this refresh's publish transaction
            # rolled back. Preserve a known failure, rather than trapping all
            # later deliberate actions behind an uncertain intent.
            failure_code: object = (
                "application_conflict"
                if isinstance(error, WorkflowConflict)
                else error.code
                if isinstance(error, PreparationWorkflowError)
                else getattr(error, "code", None)
            )
            if isinstance(failure_code, str) and failure_code in {
                "application_conflict",
                "context_conflict",
                "workflow_recovery_required",
                "cloud_consent_required",
                "session_stopped",
            }:
                with workflow.records.transaction() as tx:
                    current = tx.application(app.application_id)
                    result = failure(failure_code)
                    result.data = SavedMutationReceipt(
                        application_id=current.application_id,
                        application_version=current.version,
                        operation=mutation,
                    )
                    tx.put_saved_action(key, action.model_copy(update={"result": result}))
                return result
            raise
        with workflow.records.transaction(write=False) as tx:
            saved = tx.saved_action(key, SavedPreparationAction)
            return saved.result if saved and saved.result else failure("outcome_unknown")
