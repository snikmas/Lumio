"""Status operations behind the WorkflowService interface."""

from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import UUID

from study_abroad.application import preparation
from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.preparation_inspection import has_requested_intake_evidence_task
from study_abroad.application.workflow_policy import (
    SOURCE_MAX_AGE,
)
from study_abroad.domain.models import ActionOwner, Application, ApplicationDraft, NextAction
from study_abroad.domain.workflow import PreparationRecord, Submission, WorkflowStatus
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application import workflow as _module


def application_status(
    self: _module.WorkflowService, tx: WorkflowTransaction, app: Application
) -> WorkflowStatus:
    """Derive current status for an application loaded in the caller's transaction."""
    from study_abroad.application.home_journey import journey_status

    state = tx.preparation(app.application_id)
    readiness = self._readiness(tx, app, state)
    unresolved_target = bool(self._blocking_target_choices(tx, app))
    journey = journey_status(
        tx,
        app,
        state,
        unresolved_target=(
            unresolved_target
            or not app.draft.target.has_core_identity
            or app.draft.preparation_state == "needs_target_clarification"
        ),
        ready_for_review=readiness.ready_for_review,
    )
    status = WorkflowStatus(
        **preparation.build_application_status(app).model_dump(),
        journey=journey,
        paused=state.paused,
        pause_reason=state.pause_reason,
        sources=app.draft.evidence,
        changes=state.history,
        pending_target_choices=self._pending_choices(tx, app.application_id),
        last_refresh_attempt_at=state.last_refresh_attempt_at,
        last_refresh_succeeded_at=state.last_refresh_succeeded_at,
        refresh_error=state.refresh_error,
        deadline=state.deadline,
    )
    status.blockers = list(dict.fromkeys([*status.blockers, *readiness.blockers]))
    status.unknowns = list(dict.fromkeys([*status.unknowns, *readiness.unknowns]))
    next_action = app.draft.next_action
    owner = ActionOwner.APPLICANT
    reason = "Derived from the durable preparation state."
    blocker = status.blockers[0] if status.blockers else None
    if journey.stage == "result":
        status.progress = "An application result is recorded."
        description = "Review the recorded application result."
        blocker = None
    elif (
        not journey.closed and journey.submission and journey.submission.state == "outcome_unknown"
    ):
        status.progress = "The submission outcome is unknown; no retry is authorized."
        description = "Check the exact portal handoff and reconcile the uncertain action."
        blocker = "Reconcile the uncertain submission before retrying."
    elif journey.closed:
        status.progress = "This application record is archived."
        description = "Review the archived application record."
        blocker = None
    elif journey.stage == "waiting" and journey.document_request:
        status.progress = "An applicant-recorded document request needs attention."
        description = journey.document_request.text
        reason = "This request was recorded by the applicant; no document has been submitted."
        blocker = None
    elif journey.stage == "waiting":
        status.progress = "Submission is recorded. An application result is pending."
        description = (
            "Follow up with the institution on the recorded date."
            if journey.follow_up_at
            else "Check the institution application portal for an update."
        )
        blocker = None
    elif state.paused:
        description = "Resume this paused application before starting preparation work."
    elif state.refresh_error:
        description = "Recheck the official source or provide an allowed excerpt for human review."
    elif not unresolved_target and has_requested_intake_evidence_task(app.draft):
        description = next_action.description
        owner = next_action.owner
        reason = next_action.reason
    elif not app.draft.target.has_core_identity or unresolved_target:
        description = "Resolve the consequential target choice before route-specific preparation."
    elif self._sources_stale(app.draft):
        description = "Refresh the source requirements before continuing preparation."
    elif status.blockers:
        description = "Review the listed source gaps and missing evidence with the applicant."
    else:
        description = "Review the current application package and applicant-owned actions."
    status.next_action = NextAction(
        action_id=app.draft.next_action.action_id,
        description=description,
        owner=owner,
        reason=reason,
        blocker=blocker,
    )
    return status


def _editable(
    self: _module.WorkflowService,
    tx: WorkflowTransaction,
    application_id: UUID | str,
    expected_version: int | None,
    *,
    allow_paused: bool = False,
) -> tuple[Application, PreparationRecord]:
    application = tx.application(UUID(str(application_id)))
    if expected_version is not None and application.version != expected_version:
        raise WorkflowConflict("The application changed; reload before editing.")
    attempts = tx.list("submission", Submission, application.application_id)
    if any(a.state in {"dispatching", "outcome_unknown", "simulated_success"} for a in attempts):
        raise WorkflowConflict(
            "Preserve the submitted/uncertain record; reconcile or start a new application."
        )
    state = tx.preparation(application.application_id)
    if state.paused and not allow_paused:
        raise WorkflowConflict("This application is paused; resume it before preparation work.")
    return application, state


def pause_application(
    self: _module.WorkflowService,
    application_id: UUID | str,
    *,
    reason: str | None = None,
    expected_version: int | None = None,
) -> WorkflowStatus:
    with self.records.transaction() as tx:
        app, state = self._editable(tx, application_id, expected_version, allow_paused=True)
        state.paused = True
        if reason and reason.strip():
            state.pause_reason = reason.strip()
        # A repeated pause must also stop a concurrently dispatched resume fetch.
        state.history.append(
            {
                "kind": "paused",
                "actor": self.actor,
                "at": self.clock().isoformat(),
                "reason": state.pause_reason,
            }
        )
        tx.save_preparation(state, app.version)
    return self.get_application_status(application_id)


def _sources_stale(self: _module.WorkflowService, draft: ApplicationDraft) -> bool:
    now = self.clock()
    return not draft.evidence or any(
        e.checked_at > now or now - e.checked_at > SOURCE_MAX_AGE for e in draft.evidence
    )


def resume_application(
    self: _module.WorkflowService,
    application_id: UUID | str,
    *,
    expected_version: int | None = None,
) -> WorkflowStatus:
    before = self.get_application(application_id)
    if expected_version is not None and before.version != expected_version:
        raise WorkflowConflict("The application changed; reload before resuming.")
    with self.records.transaction(write=False) as tx:
        state = tx.preparation(before.application_id)
    if self._sources_stale(before.draft) or state.refresh_error:
        before = self._refresh_requirements(before, allow_paused=True)
    with self.records.transaction() as tx:
        app, state = self._editable(tx, application_id, before.version, allow_paused=True)
        if state.paused:
            state.paused = False
            state.pause_reason = None
            state.history.append(
                {"kind": "resumed", "actor": self.actor, "at": self.clock().isoformat()}
            )
            tx.save_preparation(state, app.version)
    return self.get_application_status(application_id)


def start_preparation(
    self: _module.WorkflowService,
    application_id: UUID | str,
    *,
    expected_version: int | None = None,
) -> WorkflowStatus:
    # A cache hit from discovery is insufficient at preparation start.
    before = self.get_application(application_id)
    if expected_version is not None and before.version != expected_version:
        raise WorkflowConflict("The application changed; reload before preparing.")
    with self.records.transaction(write=False) as tx:
        self._editable(tx, application_id, before.version)
        if not before.draft.target.has_core_identity or self._blocking_target_choices(tx, before):
            raise WorkflowConflict("Resolve consequential target information before preparation.")
    refreshed = self._refresh_requirements(before)
    if self._sources_stale(refreshed.draft):
        raise WorkflowConflict("The rechecked source is still stale; obtain current evidence.")
    with self.records.transaction() as tx:
        app, state = self._editable(tx, application_id, refreshed.version)
        state.preparation_started = True
        state.history.append(
            {"kind": "preparation_started", "actor": self.actor, "at": self.clock().isoformat()}
        )
        tx.save_preparation(state, app.version)
    return self.get_application_status(application_id)
