"""Local-only inquiry proposals under the chat's selected application and consent."""

from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING

from study_abroad.application.gmail_records import InquiryBody
from study_abroad.application.operation_result import OperationResult
from study_abroad.application.support_views import InquiryAction, InquiryReceipt
from study_abroad.domain.json_data import JsonObject

if TYPE_CHECKING:
    from study_abroad.application.tool_runtime import WorkspaceApplications

from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import Field, ValidationError

from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    RecordNotFound,
)
from study_abroad.application.gmail import GmailPilot, MailTx, digest
from study_abroad.application.preparation_contracts import ContractModel
from study_abroad.infrastructure.gmail_provider import GmailError
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction

TOOL_NAME = "prepare_inquiry_draft"


class InquiryAttachment(ContractModel):
    document_id: UUID
    version: int = Field(ge=1, strict=True)


class InquiryDraftRequest(ContractModel):
    application_id: UUID
    expected_application_version: int = Field(ge=1, strict=True)
    question: str = Field(min_length=1, max_length=2000)
    recipient: str = Field(min_length=3, max_length=254)
    subject: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=20000)
    attachments: list[InquiryAttachment] = Field(default_factory=list, max_length=5)


def safe_inquiry_arguments(arguments: object) -> JsonObject:
    try:
        return InquiryDraftRequest.model_validate(arguments).model_dump(mode="json")
    except (ValidationError, ValueError, TypeError):
        return {"invalid_arguments": True}


def failure(code: str) -> OperationResult[InquiryReceipt]:
    messages = {
        "inquiry_context_required": "Use a consented chat with an explicitly selected application.",
        "context_conflict": (
            "The selected application or task changed. "
            "Reopen the intended application before drafting."
        ),
        "action_required": "A trusted stable action identity is required to save an inquiry.",
        "action_conflict": "This action identity belongs to a different inquiry request.",
        "invalid_arguments": "The inquiry fields or selected attachment versions are invalid.",
        "application_not_found": "The selected saved application was not found.",
        "document_not_found": "A selected application attachment was not found.",
        "application_storage_error": (
            "The inquiry could not be saved. "
            "Check retained records before retrying the same request."
        ),
        "cloud_consent_required": "Chat consent was removed; no inquiry draft was saved.",
        "consent_conflict": "Chat permission changed; check consent before drafting again.",
        "session_stopped": "This chat was stopped before the inquiry was saved.",
        "gmail_stale_application": (
            "The application changed or was archived. Reopen its current version before drafting."
        ),
        "gmail_stale_or_foreign_attachment": (
            "Select current attachment versions from the intended application."
        ),
    }
    return {
        "ok": False,
        "error": {
            "code": code,
            "message": messages.get(
                code,
                "The inquiry was not saved. Check the selected application "
                "and current file versions.",
            ),
        },
    }


def prepare_inquiry(
    applications: WorkspaceApplications,
    arguments: object,
    *,
    action_id: str | None = None,
    chat_id: UUID | str | None = None,
    selected_application_id: UUID | str | None = None,
    expected_binding_revision: int | None = None,
    permission_check: Callable[[], None] | None = None,
) -> OperationResult[InquiryReceipt]:
    # Import here to avoid importing the model graph while composing its tools.
    from study_abroad.agent.chat import ChatError

    try:
        request = InquiryDraftRequest.model_validate(arguments)
        if (
            not chat_id
            or not selected_application_id
            or not callable(permission_check)
            or type(expected_binding_revision) is not int
        ):
            return failure("inquiry_context_required")
        if str(request.application_id) != str(selected_application_id):
            return failure("context_conflict")
        if not isinstance(action_id, str) or not 1 <= len(action_id) <= 128:
            return failure("action_required")
        permission_check()
        action_key = digest([str(chat_id), action_id])
        fingerprint = digest(request.model_dump(mode="json"))
        with applications._open() as repository:
            service = applications._workflow(repository)
            with service.records.transaction() as base:
                context = PreparationTransaction(
                    base.session, gmail_gates=base.gmail_gates, workspace=base.workspace
                )
                _, revision = context.binding(UUID(str(chat_id)))
                if revision != expected_binding_revision:
                    return failure("context_conflict")
                app_id = str(request.application_id)
                GmailPilot._application(MailTx(base), app_id)
                permission_check()
                tx = MailTx(base)
                previous = tx.record("inquiry_action:" + action_key, InquiryAction)
                if previous:
                    if previous["fingerprint"] != fingerprint:
                        return failure("action_conflict")
                    return previous["result"]
                payload: InquiryBody = {
                    "application_version": request.expected_application_version,
                    "question": request.question,
                    "recipient": request.recipient,
                    "subject": request.subject,
                    "body": request.body,
                    "attachments": [
                        {"document_id": str(item.document_id), "version": item.version}
                        for item in request.attachments
                    ],
                }
                identifier = str(uuid5(NAMESPACE_URL, "lumio:inquiry-draft:" + action_key))
                row = GmailPilot.save_local_draft(
                    tx, service, app_id, payload, identifier, permission_check=permission_check
                )
                result: OperationResult[InquiryReceipt] = {
                    "ok": True,
                    "data": {
                        "application_id": app_id,
                        "application_version": row["application_version"],
                        "draft_id": row["draft_id"],
                        "revision": row["revision"],
                        "saved": True,
                        "approval_required": True,
                        "account_bound": False,
                        "message": "Inquiry draft saved for " + row["application_label"] + ". "
                        "Open this application's University inquiry & replies panel and choose "
                        "Review saved inquiry. Verify the sending account, recipient, message and "
                        "attachment versions before approving. No email was sent by this drafting "
                        "action. Check the current review record for later edits or delivery.",
                    },
                }
                tx.put(
                    "inquiry_action:" + action_key,
                    {
                        "fingerprint": fingerprint,
                        "result": result,
                    },
                )
                return result
    except (ValidationError, ValueError, TypeError) as error:
        return failure(error.code if isinstance(error, GmailError) else "invalid_arguments")
    except (ApplicationNotFound, RecordNotFound, ApplicationStorageError) as error:
        return failure(
            "application_not_found"
            if isinstance(error, ApplicationNotFound)
            else "document_not_found"
            if isinstance(error, RecordNotFound)
            else "application_storage_error"
        )
    except ChatError as error:
        return failure(error.code)
