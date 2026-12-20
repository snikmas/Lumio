"""Submission operations behind the WorkflowService interface."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Literal
from uuid import UUID

from study_abroad.application.diagnostics import report_unexpected
from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.workflow_policy import (
    HUMAN_STEPS,
    package_digest,
)
from study_abroad.domain.models import SourceMode
from study_abroad.domain.workflow import (
    Approval,
    Document,
    ReviewPackage,
    Submission,
    SubmissionHandoff,
    SubmissionStatus,
)
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application import workflow as _module


def prepare_submission_review(
    self: _module.WorkflowService, application_id: UUID | str, *, deadline: datetime | None = None
) -> ReviewPackage:
    with self.records.transaction() as tx:
        app = tx.application(UUID(str(application_id)))
        state = tx.preparation(app.application_id)
        if state.paused:
            raise WorkflowConflict(
                "This application is paused; resume it before preparing a review."
            )
        readiness = self._readiness(tx, app, state)
        fixture = bool(app.draft.evidence) and all(
            e.mode == SourceMode.FIXTURE for e in app.draft.evidence
        )
        destination = str(app.draft.target.candidate_url)
        if app.draft.application_kind == "scholarship":
            selected = next(
                s
                for s in app.draft.scholarships
                if s.scholarship_id == app.draft.scholarship_target_id
            )
            destination = (
                str(selected.application_url)
                if selected.application_url
                else "Unknown scholarship application destination"
            )
        package = ReviewPackage(
            package_version=app.version,
            application_id=app.application_id,
            application_version=app.version,
            created_at=self.clock(),
            destination=destination,
            route="fixture" if fixture else "human_handoff",
            draft=app.draft,
            documents=[tx.get("document", did, Document) for did in state.document_ids],
            facts=list(state.facts.values()),
            answers=state.answers,
            readiness=readiness,
            human_steps=HUMAN_STEPS,
            deadline=deadline or state.confirmed_deadline,
        )
        package.digest = package_digest(package)
        tx.put("package", package.package_id, package, app.application_id)
        return package


def _checked_package(
    self: _module.WorkflowService, tx: WorkflowTransaction, package_id: UUID | str
) -> ReviewPackage:
    package = tx.get("package", UUID(str(package_id)), ReviewPackage)
    if package.digest != package_digest(package):
        raise WorkflowConflict("The review package failed its integrity check.")
    app = tx.application(package.application_id)
    if app.version != package.application_version:
        raise WorkflowConflict("The application changed; review a new package.")
    readiness = self._readiness(tx, app, tx.preparation(app.application_id))
    if not readiness.ready_for_review:
        raise WorkflowConflict(
            "Resolve current readiness blockers before final approval or dispatch."
        )
    if package.deadline and package.deadline <= self.clock():
        raise WorkflowConflict("The package deadline has passed.")
    return package


def approve_submission(
    self: _module.WorkflowService, package_id: UUID | str, package_version: int
) -> Approval:
    if type(package_version) is not int or package_version < 1:
        raise ValueError("Approval needs an explicit positive integer package version.")
    with self.records.transaction() as tx:
        package = self._checked_package(tx, package_id)
        if package.package_version != package_version:
            raise WorkflowConflict("Approval must identify the exact reviewed package version.")
        now = self.clock()
        expiry = (
            min(now + timedelta(hours=24), package.deadline)
            if package.deadline
            else now + timedelta(hours=24)
        )
        approval = Approval(
            package_id=package.package_id,
            package_version=package.package_version,
            package_digest=package.digest,
            application_version=package.application_version,
            actor=self.actor,
            created_at=now,
            expires_at=expiry,
        )
        tx.put("approval", approval.approval_id, approval, package.application_id)
        return approval


def revoke_submission_approval(self: _module.WorkflowService, approval_id: UUID | str) -> None:
    with self.records.transaction() as tx:
        approval = tx.get("approval", UUID(str(approval_id)), Approval)
        if approval.actor != self.actor or approval.consumed_at:
            raise WorkflowConflict("Approval cannot be revoked by this actor or after dispatch.")
        approval.revoked_at = self.clock()
        package = tx.get("package", approval.package_id, ReviewPackage)
        tx.put("approval", approval.approval_id, approval, package.application_id)


def submit_application(
    self: _module.WorkflowService, package_id: UUID | str, approval_id: UUID | str
) -> Submission:
    with self.records.transaction() as tx:
        package = tx.get("package", UUID(str(package_id)), ReviewPackage)
        if package.digest != package_digest(package):
            raise WorkflowConflict("The review package failed its integrity check.")
        attempts = tx.list("submission", Submission, package.application_id)
        existing = next((a for a in attempts if a.package_id == package.package_id), None)
        if existing:
            if existing.approval_id != UUID(str(approval_id)):
                raise WorkflowConflict("Replay must identify the original approval.")
            original_approval = tx.get("approval", existing.approval_id, Approval)
            if original_approval.actor != self.actor:
                raise WorkflowConflict("This approval belongs to another applicant.")
            return existing
        # Freshness, deadline and current readiness govern a new dispatch,
        # never a read of the durable result of an earlier dispatch.
        approval = tx.get("approval", UUID(str(approval_id)), Approval)
        if approval.expires_at <= self.clock():
            raise WorkflowConflict("Approval expired or its deadline has passed.")
        package = self._checked_package(tx, package_id)
        if any(
            a.state in {"dispatching", "outcome_unknown", "simulated_success"} for a in attempts
        ):
            raise WorkflowConflict("Reconcile the previous outcome before any new submission.")
        approval = tx.get("approval", UUID(str(approval_id)), Approval)
        now = self.clock()
        if (
            approval.package_id != package.package_id
            or approval.package_version != package.package_version
            or approval.package_digest != package.digest
            or approval.application_version != package.application_version
            or approval.actor != self.actor
            or approval.expires_at <= now
            or approval.created_at > now
            or approval.consumed_at
            or approval.revoked_at
        ):
            raise WorkflowConflict(
                "Approval is expired, revoked, consumed or does not match this package."
            )
        if package.route != "fixture" or getattr(self.submissions, "mode", None) != "fixture":
            raise WorkflowConflict("No verified live route is configured; create a human handoff.")
        if any(document.mode != "fixture" for document in package.documents):
            raise WorkflowConflict("Simulated submission requires synthetic fixture originals.")
        approval.consumed_at = now
        submission = Submission(
            attempt=max((a.attempt for a in attempts), default=0) + 1,
            application_id=package.application_id,
            package_id=package.package_id,
            application_version=package.application_version,
            approval_id=approval.approval_id,
            created_at=now,
            state="dispatching",
            detail="Durable intent recorded; outcome not yet known.",
        )
        tx.put("approval", approval.approval_id, approval, package.application_id)
        tx.put("submission", submission.submission_id, submission, package.application_id)
    # Adapter runs after commit, outside all database transactions. A crash
    # leaves dispatching visible as unknown and cannot cause blind retry.
    try:
        assert self.submissions is not None
        state, receipt, detail = self.submissions.submit(package, submission.submission_id)
        if state not in {"simulated_success", "failed", "human_handoff"}:
            raise ValueError("Adapter returned an unsupported result.")
        if state == "simulated_success" and not receipt:
            raise ValueError("A simulated success needs its fixture receipt.")
        result = Submission.model_validate(
            {
                **submission.model_dump(),
                "state": state,
                "receipt": receipt,
                "detail": detail,
            }
        )
    except Exception as error:
        report_unexpected("submission_adapter", error)
        result = Submission.model_validate(
            {
                **submission.model_dump(),
                "state": "outcome_unknown",
                "receipt": None,
                "detail": (
                    "Outcome unknown; reconcile before retrying. No live submission is established."
                ),
            }
        )
    with self.records.transaction() as tx:
        tx.put("submission", result.submission_id, result, result.application_id)
    return result


def create_submission_handoff(
    self: _module.WorkflowService, application_id: UUID | str
) -> SubmissionHandoff:
    package = self.prepare_submission_review(application_id)
    return SubmissionHandoff(
        application_id=package.application_id,
        destination=package.destination,
        documents=package.documents,
        answers=package.answers,
        steps=[
            *package.readiness.blockers,
            *HUMAN_STEPS,
            "Open the official destination and check its current intake and route.",
            "Review the named originals and answers, then complete any applicant-owned action.",
        ],
        return_instructions=(
            "Return the institution's receipt or independently verifiable status. "
            "A reported completion is not verified submission."
        ),
    )


def get_submission_status(
    self: _module.WorkflowService, application_id: UUID | str
) -> SubmissionStatus:
    with self.records.transaction(write=False) as tx:
        app = tx.application(UUID(str(application_id)))
        submissions = sorted(
            tx.list("submission", Submission, app.application_id),
            key=lambda a: a.attempt,
        )
        state: Literal[
            "not_submitted",
            "dispatching",
            "simulated_success",
            "failed",
            "outcome_unknown",
            "human_handoff",
            "applicant_reported",
            "institution_acknowledged",
        ] = submissions[-1].state if submissions else "not_submitted"
        if state == "dispatching":
            state = "outcome_unknown"
        lifecycle = tx.preparation(app.application_id).lifecycle
        if lifecycle.submission_unknown_at:
            state = "outcome_unknown"
        elif lifecycle.institution_receipt:
            state = "institution_acknowledged"
        elif lifecycle.applicant_reported_at:
            state = "applicant_reported"
        return SubmissionStatus(
            application_id=app.application_id, submissions=submissions, state=state
        )
