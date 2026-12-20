"""Readiness operations behind the WorkflowService interface."""

from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import UUID

from study_abroad.application.target_resolution import normalized
from study_abroad.application.workflow_policy import (
    ADMINISTRATIVE_FIELDS,
    DocumentIntegrity,
)
from study_abroad.domain.models import Application, EvidenceState, Requirement
from study_abroad.domain.workflow import Document, PreparationRecord, Readiness
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application import workflow as _module


def _original_integrity(
    self: _module.WorkflowService,
    tx: WorkflowTransaction,
    document_id: UUID,
    integrity: DocumentIntegrity,
) -> tuple[Document | None, str | None]:
    if document_id not in integrity:
        document = tx.maybe("document", document_id, Document)
        problem = None
        if document is None:
            problem = "The registered document is missing or unreadable."
        else:
            try:
                self.documents.verify(document)
            except ValueError as exc:
                problem = str(exc)
        integrity[document_id] = (document, problem)
    return integrity[document_id]


def _requirement_blockers(
    self: _module.WorkflowService,
    tx: WorkflowTransaction,
    app: Application,
    state: PreparationRecord,
    requirement: Requirement,
    integrity: DocumentIntegrity,
) -> tuple[list[str], list[str]]:
    evidence = []
    fulfilment: list[str] = []
    if any(
        value and normalized(value) not in normalized(requirement.applicable_scope)
        for value in (app.draft.target.programme, app.draft.target.intake)
    ):
        evidence.append(
            f"Requirement scope does not establish this programme/intake: {requirement.text}"
        )
    if requirement.evidence_state != EvidenceState.SUPPORTED:
        evidence.append(f"Requirement evidence needs review: {requirement.text}")
        return evidence, fulfilment

    confirmation = state.confirmations.get(str(requirement.requirement_id))
    if not confirmation:
        fulfilment.append(f"Applicant fulfilment is unconfirmed: {requirement.text}")
    if requirement.fulfilment in {"unassessed", "human"}:
        fulfilment.append(f"Requirement needs source review or human action: {requirement.text}")
    elif confirmation and requirement.fulfilment == "fact" and not confirmation.fact_keys:
        fulfilment.append(f"Required confirmed facts are missing: {requirement.text}")
    elif confirmation and requirement.fulfilment == "document":
        originals = (
            self._original_integrity(tx, did, integrity) for did in confirmation.document_ids
        )
        if not any(
            document is not None and document.kind == requirement.document_kind and not problem
            for document, problem in originals
        ):
            fulfilment.append(f"Required original is missing: {requirement.text}")
    return evidence, fulfilment


def _readiness(
    self: _module.WorkflowService,
    tx: WorkflowTransaction,
    app: Application,
    state: PreparationRecord,
    requirement_blockers: list[str] | None = None,
    *,
    integrity: DocumentIntegrity | None = None,
) -> Readiness:
    integrity = integrity if integrity is not None else {}
    blockers = []
    if state.lifecycle.applicant_reported_at or state.lifecycle.institution_receipt:
        blockers.append("Submission is already recorded; no new dispatch is authorized.")
    if state.lifecycle.submission_unknown_at:
        blockers.append("Reconcile the uncertain submission before any retry.")
    unknowns = [
        *app.draft.source_gaps,
        "No verified live submission route is configured.",
    ]
    if state.paused:
        blockers.append("Application preparation is paused; explicitly resume it to continue.")
    if state.refresh_error:
        blockers.append(f"Source refresh failed: {state.refresh_error}")
    if self._blocking_target_choices(tx, app):
        blockers.append("A consequential target choice is unresolved; select its resolution.")
    if state.deadline_needs_review:
        blockers.append("The deadline source changed; confirm its date and time zone again.")
    if state.deadline and state.deadline <= self.clock():
        if state.confirmed_deadline is None:
            blockers.append("The recorded deadline has passed. Check the date before submission.")
        else:
            blockers.append(
                "The confirmed application deadline has passed; check the official route."
            )
    if state.confirmed_deadline is None:
        unknowns.append("No exact application deadline/time zone has been confirmed.")
    if not app.draft.target.has_core_identity:
        blockers.append("Consequential target identity or intake is missing.")
    if app.draft.preparation_state == "needs_target_clarification":
        blockers.append("The programme or route identity still needs explicit clarification.")
    if app.draft.application_kind == "scholarship":
        selected = next(
            s for s in app.draft.scholarships if s.scholarship_id == app.draft.scholarship_target_id
        )
        if selected.application_url is None:
            blockers.append("The selected scholarship's application destination is unknown.")
        if selected.consideration_state == "not_applicable":
            blockers.append("The selected scholarship is not applicable to this application.")
        elif selected.consideration_state != "applicable":
            blockers.append(
                "The selected scholarship's applicability is unassessed or needs review."
            )
        if selected.evidence_state != EvidenceState.SUPPORTED:
            blockers.append("The selected scholarship's terms are not supported.")
    if not app.draft.requirements_complete:
        blockers.append("This checklist may be incomplete.")
    if not app.draft.requirements:
        blockers.append("No sourced requirements have been established.")
    if requirement_blockers is None:
        requirement_blockers = []
        for requirement in app.draft.requirements:
            evidence, fulfilment = self._requirement_blockers(
                tx, app, state, requirement, integrity
            )
            requirement_blockers.extend(evidence + fulfilment)
    blockers.extend(requirement_blockers)
    if self._sources_stale(app.draft):
        blockers.append("Source checks are stale or future-dated; refresh the requirements.")
    if state.conflicts:
        blockers.append("Conflicting applicant facts require resolution.")
    for document_id in state.document_ids:
        _, problem = self._original_integrity(tx, document_id, integrity)
        if problem:
            blockers.append(problem)
    if not app.draft.fees:
        unknowns.append("Fees and other costs are unknown.")
    for fee in app.draft.fees:
        if fee.evidence_state != EvidenceState.SUPPORTED or fee.money.amount is None:
            unknowns.append(f"Fee needs review: {fee.description}")
    if (
        any(fact.key in ADMINISTRATIVE_FIELDS for fact in state.facts.values())
        and not state.answers
    ):
        blockers.append("Prepare administrative answers from the current confirmed facts.")
    return Readiness(
        application_id=app.application_id,
        application_version=app.version,
        ready_for_review=not blockers,
        blockers=list(dict.fromkeys(blockers)),
        unknowns=unknowns,
        verification="applicant_confirmed" if state.confirmations else "unassessed",
    )


def check_application_readiness(
    self: _module.WorkflowService, application_id: UUID | str
) -> Readiness:
    with self.records.transaction(write=False) as tx:
        app = tx.application(UUID(str(application_id)))
        return self._readiness(tx, app, tx.preparation(app.application_id))
