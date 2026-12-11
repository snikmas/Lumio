"""Minimal read-only portal projection; navigation references stay in app-local artifacts."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import AbstractContextManager
from typing import TYPE_CHECKING

from pydantic import TypeAdapter

from study_abroad.application.support_views import (
    PortalReference,
    PortalReviewData,
    PortalReviewResult,
)
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application.workflow import WorkflowService

from uuid import UUID

from study_abroad.application import hit_portal_route as hit
from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    RecordNotFound,
    WorkflowConflict,
)
from study_abroad.application.portal_pilot import PortalPilot
from study_abroad.domain.portal_pilot import PortalPackage, PortalPreparation
from study_abroad.domain.workflow import Approval
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction

TOOL_NAME = "get_portal_review"

STATUS_TEXT = {
    "unsupported": "This selected application has no supported named portal preparation.",
    "needs_confirmation": (
        "Applicant details or account-route applicability still need confirmation."
    ),
    "needs_review": "Conflicting details, linked identity or source conditions need review.",
    "outcome_unknown": "A portal action has an uncertain outcome. Reconcile that exact step first.",
    "applicant_reported": "Application completion is applicant-reported, not verified by HIT.",
    "receipt_entered": "Receipt evidence was entered manually; it is not independently verified.",
    "result_recorded": "An outcome was recorded manually. Inspect its provenance in Applications.",
    "expired": "The saved package review has expired. Recheck and review a new package.",
    "stale": "The saved package no longer matches current preparation. Review the current records.",
    "preparation_incomplete": "No exact review package has been saved yet.",
    "review_available": "A current reference package is saved for the applicant's review.",
    "approval_saved": (
        "An unused local-handoff approval is saved; no external action is authorized."
    ),
    "handoff_saved": (
        "A current reference handoff is saved. Open its controls to review the next human step."
    ),
    "history_only": "The earlier handoff is not for the current package. Review the new package.",
    "paused": (
        "This preparation is paused or archived; inspect its direct controls before continuing."
    ),
}


def failure(code: str, message: str) -> tuple[PortalReviewResult, None]:
    return {"ok": False, "error": {"code": code, "message": message}}, None


def read_portal_review(
    workflow_access: Callable[[], AbstractContextManager[WorkflowService]],
    *,
    selected_application_id: UUID | str | None = None,
    turn_application_id: UUID | str | None = None,
    chat_id: UUID | str | None = None,
    expected_binding_revision: int | None = None,
    permission_check: Callable[[], None] | None = None,
    action_id: str | None = None,
    caller_scope: str = "direct",
) -> tuple[PortalReviewResult, PortalReference | None]:
    """Host context/consent are required; no application ID or authority comes from tool args."""
    if (
        not selected_application_id
        or not chat_id
        or not callable(permission_check)
        or not turn_application_id
        or type(expected_binding_revision) is not int
    ):
        return failure(
            "portal_context_required", "Select an application in this conversation first."
        )
    try:
        application_id = UUID(str(selected_application_id))
        turn_id, chat_uuid = UUID(str(turn_application_id)), UUID(str(chat_id))
    except (TypeError, ValueError, AttributeError):
        return failure(
            "portal_context_required", "Select an application in this conversation first."
        )
    if application_id != turn_id:
        return failure("context_conflict", "Select the intended application before this request.")
    permission_check()
    try:
        with workflow_access() as workflow, workflow.records.transaction(write=False) as tx:
            _, binding = PreparationTransaction(
                tx.session, gmail_gates=tx.gmail_gates, workspace=tx.workspace
            ).binding(chat_uuid)
            if binding != expected_binding_revision:
                return failure("context_conflict", "Conversation selection changed; reload it.")
            result = _projection(PortalPilot(workflow), tx, application_id)
    except (ApplicationNotFound, RecordNotFound):
        result = failure("application_unavailable", "The selected saved record is unavailable.")
    except (ApplicationStorageError, OSError):
        result = failure("application_storage_error", "Saved portal status could not be read.")
    except (WorkflowConflict, ValueError):
        result = failure("portal_review_unavailable", "Reopen the selected application's controls.")
    # A revocation/Stop during storage access must not publish even the minimal projection.
    permission_check()
    return result


def _projection(
    service: PortalPilot,
    tx: WorkflowTransaction,
    application_id: UUID,
) -> tuple[PortalReviewResult, PortalReference | None]:
    app = tx.application(application_id)
    record = tx.maybe("portal_preparation", application_id, PortalPreparation)
    if record is None:
        return {"ok": True, "data": {"state": "unsupported", "package": "not_prepared"}}, None
    service._owned(tx, application_id)
    try:
        service._bound(tx, application_id)
    except WorkflowConflict:
        return {"ok": True, "data": {"state": "unsupported", "package": "stale"}}, None
    state, now = tx.preparation(application_id), service.clock()
    package = (
        tx.maybe("portal_package", record.package_id, PortalPackage) if record.package_id else None
    )
    package_state = "not_prepared"
    if package:
        package_state = "expired" if package.expires_at <= now else "stale"
        if package_state != "expired":
            try:
                service._checked_package(tx, record, app, package.package_id, package.digest)
                package_state = "current"
            except (WorkflowConflict, ValueError):
                pass
    required = {"legal_name", "passport_number"}
    if record.registration_mode == "first_time":
        required.add("registration_email")
    facts_state = "confirmed"
    if record.registration_mode is None or not all(
        key in record.fact_keys and key in state.facts for key in required
    ):
        facts_state = "unconfirmed"
    elif service._review_issues(tx, record, app, state):
        facts_state = "needs_review"
    approval = (
        tx.maybe("portal_approval", record.approval_id, Approval) if record.approval_id else None
    )
    approval_state = "not_requested"
    if approval:
        approval_state = (
            "used"
            if approval.consumed_at
            else "revoked"
            if approval.revoked_at
            else "expired"
            if approval.expires_at <= now
            else "stale"
        )
        if (
            approval_state == "stale"
            and package_state == "current"
            and package is not None
            and approval.actor == service.actor
            and approval.created_at <= now
            and approval.package_id == package.package_id
            and approval.package_digest == package.digest
            and approval.application_version == app.version
            and approval.package_version == record.content_revision
        ):
            approval_state = "current"
    history = service._history(tx, application_id)
    pending = service._pending(history)
    handoff_state = (
        "current"
        if package_state == "current"
        and any(
            h.handoff_id == record.handoff_id and h.package_id == record.package_id for h in history
        )
        else "history_only"
        if history
        else "not_saved"
    )
    status = (
        "outcome_unknown"
        if pending or state.lifecycle.submission_unknown_at
        else "receipt_entered"
        if state.lifecycle.institution_receipt
        else "result_recorded"
        if state.lifecycle.result
        else "applicant_reported"
        if state.lifecycle.applicant_reported_at
        else "paused"
        if state.paused or state.archived
        else "needs_confirmation"
        if facts_state == "unconfirmed"
        else "needs_review"
        if facts_state == "needs_review"
        else "expired"
        if package_state == "expired"
        else "stale"
        if package_state == "stale"
        else "preparation_incomplete"
        if package_state == "not_prepared"
        else "approval_saved"
        if approval_state == "current"
        else "handoff_saved"
        if handoff_state == "current"
        else "history_only"
        if handoff_state == "history_only"
        else "review_available"
    )
    # No fact values, filenames, receipts, source text, digests, record/document IDs or URLs.
    data: PortalReviewData = {
        "state": status,
        "package": package_state,
        "facts": facts_state,
        "approval": approval_state,
        "handoff": handoff_state,
        "application_kind": app.draft.application_kind,
        "instruction_language": record.instruction_language,
        "selected_originals": len(package.documents)
        if package
        else sum(map(len, record.documents.values())),
        "eligibility": "unassessed",
        "live_execution": "unavailable",
        "institution_confirmed": False,
    }
    navigation: PortalReference = {
        "application_id": str(application_id),
        "application_version": app.version,
        "preparation_revision": record.revision,
        "package_id": str(package.package_id) if package else None,
    }
    return {"ok": True, "data": data}, navigation


def render_portal_review(result: object) -> str:
    parsed = json_object(result)
    if not parsed.get("ok"):
        error = TypeAdapter(JsonObject).validate_python(parsed["error"])
        return TypeAdapter(str).validate_python(error["message"])
    data = TypeAdapter(PortalReviewData).validate_python(parsed["data"])
    text = STATUS_TEXT[data["state"]]
    packages = {
        "not_prepared": "not prepared",
        "expired": "expired",
        "stale": "needs a fresh review",
        "current": "current saved reference",
    }
    facts = {
        "unconfirmed": "not confirmed",
        "needs_review": "need review",
        "confirmed": "confirmed reference details",
    }
    if data["state"] != "unsupported":
        kind = "Admission" if data["application_kind"] == "admission" else hit.AWARD
        text = (
            f"{hit.INSTITUTION} · {hit.FACULTY} · {hit.PROGRAMME} · master's · 2027 · "
            f"{kind} · {data['instruction_language']} instruction.\n"
            + text
            + f" Package: {packages[data['package']]}. "
            + f"Applicant details: {facts[data['facts']]}; "
            + f"selected originals: {data['selected_originals']}."
        )
    if data.get("handoff") == "history_only":
        text += (
            " Earlier handoffs are history only: report or reconcile earlier actions there, "
            "but review and approve the current package before any further portal work."
        )
    return (
        "Saved-state snapshot: " + text + "\n"
        "Open Applications → this conversation's selected application → HIT portal preparation "
        "to inspect the same saved review and its current status. Only the applicant can confirm "
        "details, select file versions or approve a local handoff there. "
        "This read changed nothing. "
        "Eligibility is unassessed. Live registration, upload, submission and independent receipt "
        "verification are unavailable."
    )
